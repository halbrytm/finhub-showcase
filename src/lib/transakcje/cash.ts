import { createClient } from "@/lib/supabase/server";
import { warsawDate } from "@shared/calendar.ts";
import {
  CASH_MESSAGES,
  parseCashEntry,
  type CashEntry,
  type CashFormInput,
} from "@shared/cash/entry.ts";
import { toColorGroup } from "@/components/category-drawer/colours";
import { readCategoryChoices, type DrawerCategory } from "./category-choices";
import type { Supabase } from "./merchant-state";
import {
  CASH_GONE,
  SAVE_FAILED,
  type CashOutcome,
  type RowPatch,
} from "./outcome";

// The writes of the cash sheet (spec §4.6, AC29, AC30), as the Server Actions in
// `transakcje/actions.ts` run them: add, edit and delete a cash entry, which is a row of
// `public.transactions` with `origin = 'manual'` (§6.1). The rules — the amount read into grosze,
// the date not in the future, what is required — are `parseCashEntry` in `_shared/cash/entry.ts`,
// the same function the sheet runs; this file reads what the rules need, applies the write and
// reports what came back.
//
// Validation runs here again on what was received, whatever the sheet checked: an action is a
// public POST endpoint, and AC30 must hold when the sheet is bypassed. A request that fails it
// writes nothing and names the fields.
//
// Everything is read and written through the signed-in user's own session: RLS applies, and so
// does every trigger. Three things are the database's and are deliberately not repeated here:
//   - the shape of a cash row (`transactions_origin_shape`, §6.1): no account, PLN, a category,
//     `category_source = 'manual'`;
//   - `created_by`, forced to the caller by trigger, so it is never sent;
//   - the activity log (§6.3), written by the cash-row trigger, so nothing here logs.
//
// A closed month is edited like any other (soft close): nothing here knows whether a month is closed.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Only a code is logged: an error's message can quote the row it refused. */
function logFailure(what: string, error: { code?: string } | null): void {
  console.error(`${what} failed`, error?.code ?? "no code");
}

const failed = (): CashOutcome => ({ ok: false, fields: {}, error: SAVE_FAILED });

const gone = (): CashOutcome => ({ ok: false, fields: {}, error: CASH_GONE });

function text(value: unknown, key: string): string {
  const field = (value as Record<string, unknown> | null)?.[key];
  return typeof field === "string" ? field : "";
}

/** What a request holds, every field as text. A field that is missing or not text is read as blank,
 * so validation names it instead of the request being refused without a word. */
function readForm(value: unknown): CashFormInput {
  return {
    amount: text(value, "amount"),
    direction: text(value, "direction"),
    date: text(value, "date"),
    categoryId: text(value, "categoryId"),
    note: text(value, "note"),
  };
}

interface CategoryRecord {
  id: string;
  name: string;
  active: boolean;
  color_group: string;
}

/**
 * The category the entry is saved under, or `null` when it cannot be: no such category, or a retired
 * one — "a category is inactive: not offered in the drawer; rows keep it" (§8) — unless the entry
 * already carries it, so that an edit that leaves the category alone is not refused for it.
 */
async function readCategory(
  supabase: Supabase,
  categoryId: string,
  keeping: string | null,
): Promise<CategoryRecord | null> {
  const { data, error } = await supabase
    .from("categories")
    .select("id, name, active, color_group")
    .eq("id", categoryId)
    .maybeSingle();
  if (error) throw new Error(`category: ${error.message}`);
  const category = data as CategoryRecord | null;
  if (category === null) return null;
  return category.active || category.id === keeping ? category : null;
}

function patchOf(id: string, category: CategoryRecord): RowPatch {
  return {
    transactionId: id,
    categoryId: category.id,
    categoryName: category.name,
    colorGroup: toColorGroup(category.color_group),
  };
}

function columns(entry: CashEntry) {
  return {
    amount_minor: entry.amountMinor,
    direction: entry.direction,
    transaction_date_resolved: entry.date,
    merchant_display: entry.note,
    category_id: entry.categoryId,
    category_source: "manual" as const,
  };
}

const notACategory = (): CashOutcome => ({
  ok: false,
  fields: { category: CASH_MESSAGES.categoryMissing },
  error: null,
});

export async function performAddCash(input: unknown): Promise<CashOutcome> {
  const parsed = parseCashEntry(readForm(input), warsawDate(new Date()));
  if (!parsed.ok) return { ok: false, fields: parsed.errors, error: null };
  const { entry } = parsed;

  const supabase = await createClient();
  const category = await readCategory(supabase, entry.categoryId, null);
  if (category === null) return notACategory();

  // The columns the shape check (§6.1) requires to be null are left out, and `created_by` is the
  // trigger's. A cash entry is PLN by definition (§4.6) and always booked.
  const { data, error } = await supabase
    .from("transactions")
    .insert({ origin: "manual", status: "BOOK", currency: "PLN", ...columns(entry) })
    .select("id")
    .single();
  if (error) {
    logFailure("add cash", error);
    return failed();
  }
  return { ok: true, patch: patchOf((data as { id: string }).id, category) };
}

export async function performEditCash(input: unknown): Promise<CashOutcome> {
  const id = text(input, "id");
  if (!UUID.test(id)) return failed();
  const parsed = parseCashEntry(readForm(input), warsawDate(new Date()));
  if (!parsed.ok) return { ok: false, fields: parsed.errors, error: null };
  const { entry } = parsed;

  const supabase = await createClient();
  // Only a cash entry is edited here: a bank row has no Opis and no amount of the member's own.
  const current = await supabase
    .from("transactions")
    .select("id, category_id")
    .eq("id", id)
    .eq("origin", "manual")
    .maybeSingle();
  if (current.error) throw new Error(`cash entry: ${current.error.message}`);
  if (current.data === null) return gone();

  const category = await readCategory(
    supabase,
    entry.categoryId,
    (current.data as { category_id: string | null }).category_id,
  );
  if (category === null) return notACategory();

  const { data, error } = await supabase
    .from("transactions")
    .update(columns(entry))
    .eq("id", id)
    .eq("origin", "manual")
    .select("id");
  if (error) {
    logFailure("edit cash", error);
    return failed();
  }
  // No row came back: it was deleted between the read and the write.
  if ((data as unknown[]).length === 0) return gone();
  return { ok: true, patch: patchOf(id, category) };
}

export async function performDeleteCash(input: unknown): Promise<CashOutcome> {
  const id = text(input, "id");
  if (!UUID.test(id)) return failed();

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("transactions")
    .delete()
    .eq("id", id)
    .eq("origin", "manual")
    .select("id");
  if (error) {
    logFailure("delete cash", error);
    return failed();
  }
  if ((data as unknown[]).length === 0) return gone();
  return { ok: true, patch: null };
}

export interface CashChoices {
  /** Every active category, by name. */
  categories: DrawerCategory[];
  /** The Najczęstsze grid: at most eight ids of `categories`, most used first. */
  frequent: string[];
  frequentSharePercent: number | null;
}

/** What the category drawer opened from the cash sheet offers (§4.6: "picked with the same
 * drawer, no memory toggle"): the same categories and the same six as the drawers of a
 * transaction, from the same reader, and no toggle because there is no merchant. */
export async function loadCashChoices(now: Date): Promise<CashChoices> {
  const choices = await readCategoryChoices(await createClient(), now);
  return {
    categories: choices.categories,
    frequent: choices.frequent,
    frequentSharePercent: choices.frequentSharePercent,
  };
}
