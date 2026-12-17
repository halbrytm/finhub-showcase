import { warsawDate } from "@shared/calendar.ts";
import { itemView } from "@shared/budget/items.ts";
import type { ItemKind, ItemRefund, PreviousPlanItem } from "@shared/budget/types.ts";
import { readCategoryChoices, type CategoryChoices, type DrawerCategory } from "@/lib/transakcje/category-choices";
import {
  TRANSACTION_COLUMNS, categoryFlagsMap, choicesOf, toListRow, type Supabase, type TransactionRecord,
} from "@/lib/transakcje/data";
import { visibleTransactions } from "@/lib/transakcje/visibility";
import type { ColorGroup } from "@/components/category-drawer/colours";
import { buildItemScreen, type ItemScreen } from "./item-screen";

// The reads of an item's screens (task E2; frames B3 `wHHcY`, B4 `q1M15k`): one item with its
// payments, refunds, pins and the visible transactions they are on, and what the item form offers.
// Through the caller's own session; RLS decides what comes back (B1, B3a). Column contracts: B1
// `20261023100000_budget_plans.sql` §1, B3a `20261024100000_budget_pins.sql` §1, B7
// `20261027130000_budget_refunds_next_year.sql` (`budget_item_refunds.year_offset`).
//
// One network level per screen: every read is keyed by the item id (or the plan's year) and they go
// out together. Each table read is paged, as `budget/month.ts` pages its own.

const PAGE = 1000;

interface ReadResult { data: unknown; error: { code?: string } | null }

async function pages<T>(read: (from: number, to: number) => PromiseLike<ReadResult>): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await read(from, from + PAGE - 1);
    // Database messages can quote values: expose only the code, as budget/data.ts does.
    if (error) throw Object.assign(new Error("budget: item read failed"), { code: error.code });
    const page = data as T[];
    rows.push(...page);
    if (page.length < PAGE) return rows;
  }
}

interface ItemRecord {
  id: string;
  plan_id: string;
  name: string;
  kind: ItemKind;
  category_id: string;
  suggestion: boolean;
  budget_plans: { year: number };
  /** The hand mark (package 6, `20261028120000_budget_item_realised.sql`): one-to-one, `null` when
   * the item is not marked. */
  budget_item_realised?: { item_id: string } | null;
}

interface AmountRecord { month: number; amount_minor: number }
interface RefundRecord extends AmountRecord { year_offset: 0 | 1 }
interface PinRecord { transaction_id: string; part: string | null }

async function readItem(supabase: Supabase, itemId: string): Promise<ItemRecord | null> {
  const { data, error } = await supabase.from("budget_items")
    .select("id, plan_id, name, kind, category_id, suggestion, budget_plans(year), budget_item_realised(item_id)")
    .eq("id", itemId).maybeSingle();
  if (error) throw Object.assign(new Error("budget: item read failed"), { code: error.code });
  return data as unknown as ItemRecord | null;
}

function readPayments(supabase: Supabase, itemId: string) {
  return pages<AmountRecord>((from, to) => supabase.from("budget_item_payments")
    .select("month, amount_minor").eq("item_id", itemId).order("id").range(from, to));
}

function readRefunds(supabase: Supabase, itemId: string) {
  return pages<RefundRecord>((from, to) => supabase.from("budget_item_refunds")
    .select("month, amount_minor, year_offset").eq("item_id", itemId).order("id").range(from, to));
}

function readPins(supabase: Supabase, itemId: string) {
  return pages<PinRecord>((from, to) => supabase.from("budget_pins")
    .select("transaction_id, part").eq("item_id", itemId).order("id").range(from, to));
}

function toItem(
  record: ItemRecord,
  payments: readonly AmountRecord[],
  refunds: readonly RefundRecord[],
): PreviousPlanItem {
  return {
    id: record.id,
    name: record.name,
    kind: record.kind,
    categoryId: record.category_id,
    suggestion: record.suggestion,
    payments: payments.map((row) => ({ month: row.month, amountMinor: row.amount_minor })),
    refunds: refunds.map((row): ItemRefund => ({ month: row.month, amountMinor: row.amount_minor, yearOffset: row.year_offset })),
  };
}

export interface ItemScreenData {
  itemId: string;
  name: string;
  planYear: number;
  /** Every pin of the item, counting or not: the delete confirmation names them (§4.10). */
  pinCount: number;
  /** Package 6 (frame B3b): `hand` — marked *zrealizowana* by hand, „Przywróć jako otwartą” (AC14);
   * `auto` — *zrealizowana* by its figures (§4.5), nothing offered; `open` — not *zrealizowana*,
   * „Oznacz jako zrealizowaną” (AC12). */
  realisation: "open" | "auto" | "hand";
  screen: ItemScreen;
}

/**
 * B3: one item as of today. `null` when the item is not there (or not the member's to see), and for a
 * suggestion, which is never shown or given a status (AC8): it is edited in the plan, not looked at.
 */
export async function loadItemScreen(supabase: Supabase, itemId: string, now: Date): Promise<ItemScreenData | null> {
  const [record, payments, refunds, pins, transactions, choices] = await Promise.all([
    readItem(supabase, itemId),
    readPayments(supabase, itemId),
    readRefunds(supabase, itemId),
    readPins(supabase, itemId),
    // The visible transactions the item's pins are on, through the pins' foreign key (no second level).
    pages<TransactionRecord>((from, to) => visibleTransactions(supabase.from("transactions")
      .select(`${TRANSACTION_COLUMNS}, budget_pins!inner(item_id)`))
      .eq("budget_pins.item_id", itemId).order("id").range(from, to)),
    choicesOf(supabase, Promise.resolve([])),
  ]);
  if (record === null || record.suggestion) return null;

  const today = warsawDate(now);
  const planYear = record.budget_plans.year;
  const item = toItem(record, payments, refunds);
  const realisedByHand = (record.budget_item_realised ?? null) !== null;
  const flags = categoryFlagsMap(choices.categories);
  const rows = [...new Map(transactions.map((row) => [row.id, toListRow(row, flags)])).values()];
  const view = itemView(
    { planYear, item, realisedByHand },
    {
      rows,
      pins: pins.map((pin) => ({ transactionId: pin.transaction_id, part: pin.part, itemId, itemKind: item.kind })),
      today,
    },
  );
  if (view === null) return null;
  return {
    itemId,
    name: item.name,
    planYear,
    pinCount: pins.length,
    realisation: realisedByHand ? "hand" : view.status === "zrealizowana" ? "auto" : "open",
    screen: buildItemScreen({
      view,
      item,
      pins: pins.map((pin) => ({ transactionId: pin.transaction_id, part: pin.part })),
      rows,
      pendingIds: new Set(transactions.filter((row) => row.hold_state === "pending").map((row) => row.id)),
      categories: new Map(choices.categories.map((category) => [category.id, { name: category.name, colorGroup: category.colorGroup }])),
      today,
    }),
  };
}

// ---- The item form (B4) ----

/** What the form's category field and its category screen (K1, `CategorySheet`) read. */
export interface ItemFormCategories {
  /** Every active category, by name. */
  list: DrawerCategory[];
  /** At most eight ids of `list`, most used first (Najczęstsze). */
  frequent: string[];
  /** The item's own category when it is retired: still shown in the field, not offered. */
  retired: { id: string; name: string; colorGroup: ColorGroup } | null;
}

export interface ItemFormItem {
  id: string;
  name: string;
  kind: ItemKind;
  categoryId: string;
  suggestion: boolean;
  payments: { month: number; amountMinor: number }[];
  refunds: { month: number; amountMinor: number; yearOffset: 0 | 1 }[];
  pinCount: number;
}

export interface ItemFormData {
  plan: { id: string; year: number };
  categories: ItemFormCategories;
  /** `null` for a new item. */
  item: ItemFormItem | null;
}

function formCategories(choices: CategoryChoices, current: string | null): ItemFormCategories {
  const active = current === null || choices.categories.some((category) => category.id === current);
  return {
    list: choices.categories,
    frequent: choices.frequent,
    retired: active || current === null ? null
      : { id: current, name: choices.nameOf.get(current) ?? "Nieznana kategoria", colorGroup: "neutral" },
  };
}

/** B4 in edit mode: the item as saved. `null` when it is not there. A suggestion is editable: saving
 * it keeps it (note `OMx0d`, §4.10). */
export async function loadItemForEdit(supabase: Supabase, itemId: string, now: Date): Promise<ItemFormData | null> {
  const [record, payments, refunds, pins, choices] = await Promise.all([
    readItem(supabase, itemId),
    readPayments(supabase, itemId),
    readRefunds(supabase, itemId),
    readPins(supabase, itemId),
    readCategoryChoices(supabase, now),
  ]);
  if (record === null) return null;
  return {
    plan: { id: record.plan_id, year: record.budget_plans.year },
    categories: formCategories(choices, record.category_id),
    item: {
      id: record.id,
      name: record.name,
      kind: record.kind,
      categoryId: record.category_id,
      suggestion: record.suggestion,
      payments: payments.map((row) => ({ month: row.month, amountMinor: row.amount_minor })),
      refunds: record.kind === "wydatek"
        ? refunds.map((row) => ({ month: row.month, amountMinor: row.amount_minor, yearOffset: row.year_offset }))
        : [],
      pinCount: pins.length,
    },
  };
}

/** B4 for a new item of the plan of `year`. `null` when that year has no plan. */
export async function loadNewItemForm(supabase: Supabase, year: number, now: Date): Promise<ItemFormData | null> {
  const [plan, choices] = await Promise.all([
    supabase.from("budget_plans").select("id, year").eq("year", year).maybeSingle().then(({ data, error }) => {
      if (error) throw Object.assign(new Error("budget: plan read failed"), { code: error.code });
      return data as { id: string; year: number } | null;
    }),
    readCategoryChoices(supabase, now),
  ]);
  return plan === null ? null : { plan, categories: formCategories(choices, null), item: null };
}
