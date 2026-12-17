import { warsawDate } from "@shared/calendar.ts";
import { plainAmount } from "@shared/transactions/split-edit.ts";
import { expandSplits } from "@shared/transactions/split.ts";
import { isOutsideTotals } from "@shared/month/net.ts";
import { itemView } from "@shared/budget/items.ts";
import { refundYear as refundYearOf } from "@shared/budget/refund-year.ts";
import { compareNames } from "@shared/text/names.ts";
import { partOf } from "@shared/budget/pieces.ts";
import type { ItemKind, Pin, PiecePart, Side } from "@shared/budget/types.ts";
import { categoryFlagsMap, choicesOf, toListRow, type CategoryChoice, type ListRecord, type Supabase } from "@/lib/transakcje/data";
import { visibleTransactions } from "@/lib/transakcje/visibility";
import { rowTitle } from "@/lib/transakcje/view";
import type { BulkBudgetData, BulkRowState } from "./bulk-preview";
import { itemMeta, type BudgetSectionView, type PickerItem, type PieceView } from "./pin-outcome";

// The reads of the pin and one-off screens (E3, spec §4.5, §4.10; frames B5–B8): the BUDŻET section of
// a transaction's details, the items the pin picker lists, and what the bulk drawer's budget modes
// need to preview a selection. Through the caller's own session; RLS decides what comes back. Nothing
// here decides what may be written: the database's guard does (B3a), and a refusal is shown.
//
// Column contracts: B1 `20261023100000_budget_plans.sql` §1; B3a `20261024100000_budget_pins.sql` §1.
// Kept out of `month.ts`/`items.ts`/`_shared/budget/` (a parallel task, #165, changes them). The item
// progress and status are `_shared/budget/items.ts`'s `itemView`, unchanged.
//
// THE PREVIOUS YEAR'S REFUNDS (§4.10: the picker also lists Y−1's *wydatek* items with a refund planned
// in Y). Which year a refund falls in is `_shared/budget/refund-year.ts`'s `refundYear`, over the stored
// `budget_item_refunds.year_offset` (#165, AC30a); the same rule as `_shared/budget/items.ts`'s
// `pinPickerItems`, except that suggestions are listed here, apart (frame B7, „nie do przypięcia”).

const PAGE = 1000;
const IDS = 100;

interface ReadResult { data: unknown; error: { code?: string } | null }

async function pages<T>(read: (from: number, to: number) => PromiseLike<ReadResult>): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await read(from, from + PAGE - 1);
    // Database messages can quote values: expose only the code, as budget/data.ts does.
    if (error) throw Object.assign(new Error("budget: pin read failed"), { code: error.code });
    const page = data as T[];
    rows.push(...page);
    if (page.length < PAGE) return rows;
  }
}

async function byIds<T>(
  ids: readonly string[],
  read: (ids: string[], from: number, to: number) => PromiseLike<ReadResult>,
): Promise<T[]> {
  const unique = [...new Set(ids)];
  const chunks: string[][] = [];
  for (let at = 0; at < unique.length; at += IDS) chunks.push(unique.slice(at, at + IDS));
  return (await Promise.all(chunks.map((chunk) => pages<T>((from, to) => read(chunk, from, to))))).flat();
}

async function readCategoryChoices(supabase: Supabase): Promise<CategoryChoice[]> {
  return (await choicesOf(supabase, Promise.resolve([]))).categories;
}

interface PlanRow { id: string; year: number }

/** Every plan (B1: at most one per year, 2000–2100, so at most 101 rows). */
async function readPlans(supabase: Supabase): Promise<PlanRow[]> {
  const { data, error } = await supabase.from("budget_plans").select("id, year").order("year");
  if (error) throw Object.assign(new Error("budget: plans read failed"), { code: error.code });
  return data as PlanRow[];
}

async function readSides(
  supabase: Supabase,
  planIds: readonly string[],
): Promise<{ plan_id: string; category_id: string; side: Side }[]> {
  if (planIds.length === 0) return [];
  return pages((from, to) => supabase.from("budget_category_sides").select("plan_id, category_id, side")
    .in("plan_id", [...planIds]).order("plan_id").order("category_id").range(from, to));
}

// ---- The details screen's BUDŻET section (B5, B5b, B6) ----

const PIECE_COLUMNS =
  "id, account_id, transaction_date_resolved, amount_minor, currency, direction, description_raw, merchant_display, category_id, excluded_from_totals, transaction_pair_members(pair_id), transaction_split_parts(category_id, amount_minor)";

interface PinWithItem {
  transaction_id: string;
  part: string | null;
  item_id: string;
  budget_items: { name: string; budget_plans: { year: number } };
}

/**
 * The BUDŻET {rok} section of one visible transaction (§4.10): every piece that qualifies (AC34) or
 * carries a pin or a flag — a mark on a piece that no longer qualifies stays visible, with only its
 * removal offered. `null` when there is nothing to draw, or the row is not visible. The one exception
 * is an unsplit transaction with no category that counts in the totals and carries no pin or flag: it
 * has no piece to draw, but the section is returned with `uncategorised: true` and `pieces: []`, for
 * the hint „Najpierw nadaj kategorię” (frame B5d).
 *
 * A screen that has already read the transaction row and the categories (the details page, #114: one
 * read of each per screen) hands them in as `context`; the section then reads only the budget tables.
 * Without it the section reads the row and the categories itself (the pin picker's page).
 */
export async function loadBudgetSection(
  supabase: Supabase,
  transactionId: string,
  context?: { record: ListRecord | null; categories: CategoryChoice[] | PromiseLike<CategoryChoice[]> },
): Promise<BudgetSectionView | null> {
  const [record, categories, plans, pins, flags] = await Promise.all([
    context !== undefined
      ? context.record
      : visibleTransactions(supabase.from("transactions").select(PIECE_COLUMNS).eq("id", transactionId)).maybeSingle()
        .then(({ data, error }) => {
          if (error) throw Object.assign(new Error("budget: transaction read failed"), { code: error.code });
          return data as unknown as ListRecord | null;
        }),
    context?.categories ?? readCategoryChoices(supabase),
    readPlans(supabase),
    pages<PinWithItem>((from, to) => supabase.from("budget_pins")
      .select("transaction_id, part, item_id, budget_items(name, budget_plans(year))")
      .eq("transaction_id", transactionId).order("id").range(from, to)),
    pages<{ part: string | null }>((from, to) => supabase.from("budget_one_offs")
      .select("part").eq("transaction_id", transactionId).order("id").range(from, to)),
  ]);
  if (record === null) return null;

  const year = Number(record.transaction_date_resolved.slice(0, 4));
  // The new item's starting name and kind (#206): the row's list title, and its direction.
  const title = rowTitle(record.merchant_display, record.description_raw, record.account_id === null);
  const direction = record.direction;
  const plan = plans.find((entry) => entry.year === year) ?? null;
  const sides = new Map((await readSides(supabase, plan === null ? [] : [plan.id]))
    .map((row) => [row.category_id, row.side]));

  const byId = new Map(categories.map((category) => [category.id, category]));
  const row = toListRow(record, categoryFlagsMap(categories));
  const split = (record.transaction_split_parts ?? []).length > 0;
  const pinByPart = new Map(pins.map((pin) => [pin.part, pin]));
  const flagged = new Set(flags.map((flag) => flag.part));

  const pieces: { view: PieceView; amountMinor: number }[] = [];
  // An unsplit transaction with no category that counts in the totals (B5d); own transfers and rows
  // outside totals stay hidden (AC34).
  let uncategorised = false;
  for (const part of expandSplits([row])) {
    if (!split && part.categoryId === null && !isOutsideTotals(part)) uncategorised = true;
    const key: PiecePart = partOf(part);
    const category = part.categoryId === null ? undefined : byId.get(part.categoryId);
    const side = part.categoryId === null ? null : sides.get(part.categoryId) ?? null;
    const pin = pinByPart.get(key);
    const qualifies =
      part.categoryId !== null && !isOutsideTotals(part) && (plan === null || (side !== null && side !== "poza_planem"));
    const view: PieceView = {
      part: key,
      categoryId: part.categoryId,
      categoryName: category?.name ?? null,
      colorGroup: category?.colorGroup ?? "nieskat",
      amount: plainAmount(part.amountMinor, part.currency),
      amountMinor: part.amountMinor,
      side,
      pin: pin === undefined ? null : {
        itemId: pin.item_id, itemName: pin.budget_items.name, planYear: pin.budget_items.budget_plans.year,
      },
      flagged: flagged.has(key),
      qualifies,
    };
    if (view.qualifies || view.pin !== null || view.flagged) pieces.push({ view, amountMinor: part.amountMinor });
  }
  if (pieces.length === 0) return uncategorised ? { year, title, direction, hasPlan: plan !== null, split, uncategorised, pieces: [] } : null;
  // Largest first, ties by name, as the „KATEGORIE · PODZIAŁ” card orders the parts.
  pieces.sort((a, b) => b.amountMinor - a.amountMinor
    || compareNames(a.view.categoryName ?? "", b.view.categoryName ?? ""));
  return { year, title, direction, hasPlan: plan !== null, split, uncategorised: false, pieces: pieces.map((piece) => piece.view) };
}

// ---- The items a pin can go to (B7, B8) ----

interface ItemRow {
  id: string; plan_id: string; name: string; kind: ItemKind; category_id: string; suggestion: boolean;
  /** The hand mark (package 6, 20261028120000_budget_item_realised.sql); null when not marked. */
  budget_item_realised?: { item_id: string } | null;
}
interface AmountRow { item_id: string; month: number; amount_minor: number }
type RefundRow = AmountRow & Record<string, unknown>;

/** The calendar year and month a refund row falls in (#165: `year_offset` 0 or 1, absent = 0). */
function refundYear(planYear: number, refund: RefundRow): { year: number; month: number } {
  const yearOffset = (refund.year_offset ?? undefined) as 0 | 1 | undefined;
  return { year: refundYearOf(planYear, { month: refund.month, amountMinor: refund.amount_minor, yearOffset }), month: refund.month };
}

/**
 * The items a piece of `years` can be pinned to (§4.5, §4.10): every item of a year's plan and of the
 * next year's, and the previous year's items with a refund planned in that year. Suggestions are
 * included (B7 lists them apart, „nie do przypięcia”). Each with its status and meta line as of today.
 */
export async function loadPickerItems(
  supabase: Supabase,
  years: readonly number[],
  now: Date,
  context?: { plans?: PlanRow[]; categories?: CategoryChoice[] },
): Promise<PickerItem[]> {
  const [plans, categories] = await Promise.all([
    context?.plans ?? readPlans(supabase),
    context?.categories ?? readCategoryChoices(supabase),
  ]);
  const wanted = new Set(years.flatMap((year) => [year - 1, year, year + 1]));
  const read = plans.filter((plan) => wanted.has(plan.year));
  if (read.length === 0) return [];
  const planIds = read.map((plan) => plan.id);
  const yearOf = new Map(read.map((plan) => [plan.id, plan.year]));

  const [items, payments, refunds] = await Promise.all([
    pages<ItemRow>((from, to) => supabase.from("budget_items")
      .select("id, plan_id, name, kind, category_id, suggestion, budget_item_realised(item_id)").in("plan_id", planIds).order("id").range(from, to)),
    ...(["budget_item_payments", "budget_item_refunds"] as const).map((table) =>
      pages<RefundRow>((from, to) => supabase.from(table)
        .select("*, budget_items!inner(plan_id)").in("budget_items.plan_id", planIds).order("id").range(from, to))),
  ]);
  const yearsAsked = new Set(years);
  const listed = items.filter((item) => {
    const planYear = yearOf.get(item.plan_id)!;
    if (yearsAsked.has(planYear) || yearsAsked.has(planYear - 1)) return true;
    // The previous year's item, for its refund in an asked year (§4.10).
    return !item.suggestion && item.kind === "wydatek" && refunds!.some((refund) => refund.item_id === item.id
      && yearsAsked.has(refundYear(planYear, refund).year));
  });
  if (listed.length === 0) return [];

  const ids = listed.map((item) => item.id);
  const [pins, rows] = await Promise.all([
    byIds<{ transaction_id: string; part: string | null; item_id: string }>(ids, (chunk, from, to) =>
      supabase.from("budget_pins").select("transaction_id, part, item_id").in("item_id", chunk).order("id").range(from, to)),
    byIds<ListRecord>(ids, (chunk, from, to) => visibleTransactions(supabase.from("transactions")
      .select(`${PIECE_COLUMNS}, budget_pins!inner(item_id)`))
      .in("budget_pins.item_id", chunk).order("id").range(from, to)),
  ]);
  const flags = categoryFlagsMap(categories);
  // One transaction can have parts pinned to items of two chunks: one row for `expandSplits`.
  const listRows = [...new Map(rows.map((row) => [row.id, toListRow(row, flags)])).values()];
  const names = new Map(categories.map((category) => [category.id, category.name]));
  const today = warsawDate(now);
  const kinds = new Map(listed.map((item) => [item.id, item.kind]));
  const pinList: Pin[] = pins.map((pin) => ({
    transactionId: pin.transaction_id, part: pin.part, itemId: pin.item_id, itemKind: kinds.get(pin.item_id)!,
  }));

  return listed.map((item) => {
    const planYear = yearOf.get(item.plan_id)!;
    const own = (rows: readonly AmountRow[]) => rows.filter((row) => row.item_id === item.id)
      .map((row) => ({ month: row.month, amountMinor: row.amount_minor }));
    const itemPayments = own(payments!);
    // Refunds play no part in the status (§4.5: spent against payments).
    const view = itemPayments.length === 0 ? null : itemView(
      {
        planYear,
        item: { id: item.id, kind: item.kind, categoryId: item.category_id, suggestion: item.suggestion, payments: itemPayments, refunds: [] },
        realisedByHand: (item.budget_item_realised ?? null) !== null,
      },
      { rows: listRows, pins: pinList, today },
    );
    const refundOnly = !yearsAsked.has(planYear) && !yearsAsked.has(planYear - 1);
    const inYear = refundOnly
      ? refunds!.filter((refund) => refund.item_id === item.id)
          .map((refund) => ({ ...refundYear(planYear, refund), amountMinor: refund.amount_minor }))
          .filter((refund) => yearsAsked.has(refund.year))
          .sort((a, b) => a.year - b.year || a.month - b.month)
      : [];
    const progress = view?.progress;
    const realisedMinor =
      progress === undefined || progress.kind === "mixed-currencies" || view!.pieces.length === 0
        ? null
        : progress.kind === "wydatek" ? progress.spentMinor : progress.receivedMinor;
    const categoryName = names.get(item.category_id) ?? "";
    return {
      id: item.id,
      name: item.name,
      kind: item.kind,
      categoryId: item.category_id,
      categoryName,
      planYear,
      suggestion: item.suggestion,
      status: view?.status ?? null,
      refundOnly,
      meta: itemMeta({
        kind: item.kind,
        categoryName,
        planYear,
        payments: itemPayments,
        realisedMinor,
        plannedMinor: itemPayments.reduce((sum, payment) => sum + payment.amountMinor, 0),
        ...(inYear.length === 0 ? {} : {
          refund: { ...inYear[0]!, amountMinor: inYear.filter((r) => r.year === inYear[0]!.year).reduce((s, r) => s + r.amountMinor, 0) },
        }),
      }),
    };
  });
}

// ---- The pin picker of one piece (B7) ----

export interface PinPickerData {
  section: BudgetSectionView;
  piece: PieceView;
  items: PickerItem[];
}

/** What B7 opens on: the piece (`part` `null` for an unsplit transaction or a remainder) and the
 * items. `null` when the transaction is not visible or the piece cannot be pinned (it does not
 * qualify, §4.10, or it is not a piece of the transaction). */
export async function loadPinPicker(
  supabase: Supabase,
  transactionId: string,
  part: PiecePart,
  now: Date,
): Promise<PinPickerData | null> {
  const section = await loadBudgetSection(supabase, transactionId);
  const piece = section?.pieces.find((entry) => entry.part === part);
  if (section == null || piece === undefined || !piece.qualifies) return null;
  return { section, piece, items: await loadPickerItems(supabase, [section.year], now) };
}

// ---- The bulk drawer's budget modes (B8) ----

/** What `POST /transakcje/zbiorcza/budzet` answers for the selected rows: each row's state, the sides
 * of the plans its rows and items touch, and the items. `null` when a row is not visible. */
export async function loadBulkBudget(supabase: Supabase, ids: readonly string[], now: Date): Promise<BulkBudgetData | null> {
  const [records, categories, plans, pins, flags] = await Promise.all([
    byIds<ListRecord>(ids, (chunk, from, to) => visibleTransactions(supabase.from("transactions").select(PIECE_COLUMNS))
      .in("id", chunk).order("id").range(from, to)),
    readCategoryChoices(supabase),
    readPlans(supabase),
    byIds<{ transaction_id: string; item_id: string }>(ids, (chunk, from, to) => supabase.from("budget_pins")
      .select("transaction_id, item_id").in("transaction_id", chunk).is("part", null).order("id").range(from, to)),
    byIds<{ transaction_id: string }>(ids, (chunk, from, to) => supabase.from("budget_one_offs")
      .select("transaction_id").in("transaction_id", chunk).is("part", null).order("id").range(from, to)),
  ]);
  if (records.length !== new Set(ids).size) return null;

  const flagsOf = categoryFlagsMap(categories);
  const pinned = new Map(pins.map((pin) => [pin.transaction_id, pin.item_id]));
  const flaggedIds = new Set(flags.map((flag) => flag.transaction_id));
  const rows: BulkRowState[] = records.map((record) => {
    const row = toListRow(record, flagsOf);
    return {
      id: record.id,
      amountMinor: record.amount_minor,
      direction: record.direction,
      currency: record.currency,
      split: (record.transaction_split_parts ?? []).length > 0,
      categoryId: record.category_id,
      outside: isOutsideTotals(row),
      year: Number(record.transaction_date_resolved.slice(0, 4)),
      pinnedItemId: pinned.get(record.id) ?? null,
      flagged: flaggedIds.has(record.id),
    };
  });
  const years = [...new Set(rows.map((row) => row.year))].sort();
  const wanted = new Set(years.flatMap((year) => [year - 1, year, year + 1]));
  const touched = plans.filter((plan) => wanted.has(plan.year));
  const [sideRows, items] = await Promise.all([
    readSides(supabase, touched.map((plan) => plan.id)),
    loadPickerItems(supabase, years, now, { plans, categories }),
  ]);
  const yearOf = new Map(touched.map((plan) => [plan.id, String(plan.year)]));
  const sides: Record<string, Record<string, Side>> = {};
  for (const plan of touched) sides[String(plan.year)] = {};
  for (const side of sideRows) sides[yearOf.get(side.plan_id)!]![side.category_id] = side.side;
  return { rows, sides, items };
}
