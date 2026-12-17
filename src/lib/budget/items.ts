import type { ItemKind } from "@shared/budget/types.ts";
import type { Supabase } from "@/lib/transakcje/data";

// B4b part 2 (spec 2026-10-19-budget-2027 §4.5, AC29; brief .ai/review/budget-b4b2-impl.md decision
// 6): saving an item with its payments and refunds through `budget_save_item`
// (20261024140000_budget_edits.sql), and two single-row writes straight through B1's RLS: keeping a
// suggestion and deleting an item (its pins go by cascade, logged — B3a). Only error codes are ever
// logged: a database message can quote a value.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** AC29: the one copy of this task, B1's BU009 as the member reads it. */
export const NO_PAYMENT_MESSAGE = "Dodaj co najmniej jedną płatność";

export type ItemOutcome =
  | { ok: true; itemId: string }
  | { ok: false; reason: "no-payment"; message: typeof NO_PAYMENT_MESSAGE }
  | {
      ok: false;
      reason:
        | "invalid" // malformed, a month outside 1–12, an amount not above zero, a refund's year
        // outside the plan's year and the next (AC30)
        | "name-empty" // BU001
        | "name-too-long" // BU002
        | "not-found" // the item (update), its plan or its category does not exist
        | "forbidden"
        | "retry"
        | "save-failed";
    };

export type ItemWriteOutcome =
  | { ok: true }
  | { ok: false; reason: "invalid" | "not-found" | "forbidden" | "save-failed" };

function field(value: unknown, key: string): unknown {
  return (value as Record<string, unknown> | null)?.[key];
}

const isUuid = (value: unknown): value is string => typeof value === "string" && UUID.test(value);
const isKind = (value: unknown): value is ItemKind => value === "wydatek" || value === "wplyw";

/** `[{month, amountMinor}]` with whole numbers, and for a refund an optional whole `yearOffset`
 * (0: the plan's year, 1: the next; absent = 0). The ranges (AC30) are the database's checks. */
function amounts(
  value: unknown,
  refunds = false,
): { month: number; amountMinor: number; yearOffset?: number }[] | null {
  if (!Array.isArray(value)) return null;
  const list: { month: number; amountMinor: number; yearOffset?: number }[] = [];
  for (const entry of value) {
    const month = field(entry, "month");
    const amountMinor = field(entry, "amountMinor");
    const yearOffset = refunds ? field(entry, "yearOffset") : undefined;
    if (typeof month !== "number" || !Number.isInteger(month)
        || typeof amountMinor !== "number" || !Number.isSafeInteger(amountMinor)
        || !(yearOffset === undefined || (typeof yearOffset === "number" && Number.isInteger(yearOffset)))) {
      return null;
    }
    list.push(yearOffset === undefined ? { month, amountMinor } : { month, amountMinor, yearOffset });
  }
  return list;
}

function codeOf(error: unknown): string | undefined {
  return (error as { code?: string } | null)?.code;
}

/**
 * Inserts an item (no `id`: it needs `planId`) or replaces an existing one's name, kind, category,
 * payments and refunds (with `id`). New forms send `creationKey` (#175 I1): the UUID is the
 * inserted item id; a replay returns it without replacing content or appending child rows.
 * `suggestion: false` keeps a suggestion; nothing makes an item a suggestion (only plan creation
 * writes them). An item with no payment is refused with
 * „Dodaj co najmniej jedną płatność” (AC29). A refund's month is of the plan's year, or with
 * `yearOffset: 1` of the next (AC30). An item of kind *wpływ* is saved with no refunds, whatever
 * `refunds` says (AC30c; the RPC drops them).
 */
export async function performSaveItem(supabase: Supabase, input: unknown): Promise<ItemOutcome> {
  const id = field(input, "id");
  const planId = field(input, "planId");
  const creationKey = field(input, "creationKey");
  const name = field(input, "name");
  const kind = field(input, "kind");
  const categoryId = field(input, "categoryId");
  const suggestion = field(input, "suggestion");
  const payments = amounts(field(input, "payments"));
  const refunds = amounts(field(input, "refunds") ?? [], true);
  if (!(id === undefined || id === null || isUuid(id))
      || !(planId === undefined || isUuid(planId))
      || !(creationKey === undefined || isUuid(creationKey))
      || ((id === undefined || id === null) && planId === undefined)
      || typeof name !== "string" || !isKind(kind) || !isUuid(categoryId)
      || !(suggestion === undefined || typeof suggestion === "boolean")
      || payments === null || refunds === null) {
    return { ok: false, reason: "invalid" };
  }
  try {
    const { data, error } = await supabase.rpc("budget_save_item", {
      p_item: {
        id: id ?? null, planId: planId ?? null, name, kind, categoryId,
        ...(creationKey === undefined ? {} : { creationKey }),
        ...(suggestion === undefined ? {} : { suggestion }), payments, refunds,
      },
    });
    if (error) throw error;
    return { ok: true, itemId: data as string };
  } catch (error) {
    const code = codeOf(error);
    if (code === "BU009") return { ok: false, reason: "no-payment", message: NO_PAYMENT_MESSAGE };
    if (code === "BU001") return { ok: false, reason: "name-empty" };
    if (code === "BU002") return { ok: false, reason: "name-too-long" };
    if (code === "BU060" || code === "23503") return { ok: false, reason: "not-found" };
    if (code === "42501") return { ok: false, reason: "forbidden" };
    if (code === "40P01" || code === "40001") return { ok: false, reason: "retry" };
    if (code === "BU053" || code === "BU061" || code === "BU007" || code === "BU008"
        || code === "23514" || code === "22P02" || code === "22003") {
      return { ok: false, reason: "invalid" };
    }
    console.error("budget save item failed", code ?? "no code");
    return { ok: false, reason: "save-failed" };
  }
}

/** Keeps a suggestion (§4.2, §4.7): `suggestion` true → false, one row. Already kept: ok. */
export async function performKeepSuggestion(supabase: Supabase, input: unknown): Promise<ItemWriteOutcome> {
  const itemId = field(input, "itemId");
  if (!isUuid(itemId)) return { ok: false, reason: "invalid" };
  const { data, error } = await supabase.from("budget_items").update({ suggestion: false })
    .eq("id", itemId).select("id");
  if (error) {
    if (error.code === "42501") return { ok: false, reason: "forbidden" };
    console.error("budget keep suggestion failed", error.code ?? "no code");
    return { ok: false, reason: "save-failed" };
  }
  return (data ?? []).length === 0 ? { ok: false, reason: "not-found" } : { ok: true };
}

/** Deletes an item; its payments, refunds and pins go by cascade, each logged (B1, B3a). */
export async function performDeleteItem(supabase: Supabase, input: unknown): Promise<ItemWriteOutcome> {
  const itemId = field(input, "itemId");
  if (!isUuid(itemId)) return { ok: false, reason: "invalid" };
  const { data, error } = await supabase.from("budget_items").delete().eq("id", itemId).select("id");
  if (error) {
    if (error.code === "42501") return { ok: false, reason: "forbidden" };
    console.error("budget delete item failed", error.code ?? "no code");
    return { ok: false, reason: "save-failed" };
  }
  return (data ?? []).length === 0 ? { ok: false, reason: "not-found" } : { ok: true };
}

/** Marks an item *zrealizowana* by hand, or removes the mark (package 6 AC13, AC14), through
 * `budget_mark_item_realised` / `budget_reopen_item` (20261028120000_budget_item_realised.sql). Both
 * are no-ops when the item already is in the state asked for. Touches no payment, refund or pin. */
export async function performSetItemRealised(supabase: Supabase, input: unknown): Promise<ItemWriteOutcome> {
  const itemId = field(input, "itemId");
  const realised = field(input, "realised");
  if (!isUuid(itemId) || typeof realised !== "boolean") return { ok: false, reason: "invalid" };
  const { error } = realised
    ? await supabase.rpc("budget_mark_item_realised", { p_item_id: itemId })
    : await supabase.rpc("budget_reopen_item", { p_item_id: itemId });
  if (!error) return { ok: true };
  if (error.code === "BU063" || error.code === "23503") return { ok: false, reason: "not-found" };
  if (error.code === "BU064") return { ok: false, reason: "invalid" };
  if (error.code === "42501") return { ok: false, reason: "forbidden" };
  console.error("budget set item realised failed", error.code ?? "no code");
  return { ok: false, reason: "save-failed" };
}
