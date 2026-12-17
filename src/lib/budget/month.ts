import { createClient } from "@/lib/supabase/server";
import {
  loadMonth, sharedReads, categoryFlagsMap, toListRow, TRANSACTION_COLUMNS,
  type Supabase, type TransactionRecord,
} from "@/lib/transakcje/data";
import { visibleTransactions } from "@/lib/transakcje/visibility";
import { currentMonthKey, isMonthKey, warsawDate } from "@shared/calendar.ts";
import { refundFallsIn, refundYear } from "@shared/budget/refund-year.ts";
import {
  assembleBudgetMonth, type AmountRecord, type BaselineRecord, type BudgetMonthData,
  type FlagRecord, type ItemRecord, type LineRecord, type MonthPinRecord, type PinRecord,
  type PlanRecord, type RefundRecord, type SideRecord,
} from "./assemble";

/**
 * Server reads through createClient's request cookies (next/headers); never a service client.
 * AC56: explicit network levels AFTER the caller's requireMember(), as in loadMiesiac:
 *
 * 1: budget_plans(the month's year and the year before; year unique => <=2); loadMonth's
 *    transactions, categories, accounts, member_seen.
 * 2: loadMonth's conditional transaction_cleared (100-id chunks), member_profiles (comments),
 *    transaction_pairs (paired rows). These are loadMonth's own reads, not added here.
 * 3: budget_category_sides, budget_lines(+12 months each), budget_drobne_members, budget_items,
 *    budget_pins(month transaction ids, embeds item + plan year), budget_one_offs(month ids),
 *    budget_baseline(approved plan + month only); and budget_item_refunds of the previous year's
 *    plan (embeds item + plan year), from which refundFallsIn (_shared/budget/refund-year.ts, the
 *    one copy of the rule) picks the kept items with a refund falling in the month (AC30a).
 *    On the current month only, also kept budget_items of all earlier plans (one paged query
 *    joined to budget_plans with year < the displayed year). No list/loop of plan years:
 *    monthItems decides payment/refund arrears by its shared own-year rule (§4.8, #189, #199).
 * 4: budget_pins(all selected item ids), budget_item_payments, budget_item_refunds,
 *    visible transactions linked to those items through budget_pins.transaction_id.
 *
 * Each stage is one Promise.all; empty id sets cause no call. Level 2 disappears when loadMonth
 * needs none of its conditional reads. No plan for the month's year (§4.10 „B2”): level 3 is the
 * previous year's refunds plus earlier kept items on the current month; level 4 runs for the
 * selected items. A non-current month with neither plan stops after loadMonth. No per-item/transaction
 * calls: IN lists are batched in parallel chunks of 100 (URL size), each table read is paged.
 * Full 1000-row pages add a round for the next page, as loadMonth itself does. Lines' month
 * embeds cannot exceed 12 (B1 PK + month check); plan lookup cannot exceed 2 (unique year).
 * The level-4 transaction FK semijoin avoids a pins -> transaction ids fifth serial level;
 * the pin array is only an existence filter, never consumed (or assumed complete).
 * No probe/injected client: the same createClient/fetch boundary as tests/speed-114/.
 */
const PAGE = 1000;
const IDS = 100;
// `budget_item_realised`: the hand mark (package 6, 20261028120000), one-to-one, null when absent.
const ITEM_COLUMNS = "id, plan_id, name, kind, category_id, suggestion, budget_plans(year), budget_item_realised(item_id)";

interface ReadResult { data: unknown; error: { code?: string } | null }

async function pages<T>(read: (from: number, to: number) => PromiseLike<ReadResult>): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await read(from, from + PAGE - 1);
    // Database messages can quote values: expose only the code, as budget/data.ts does.
    if (error) throw Object.assign(new Error("budget: month read failed"), { code: error.code });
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

/** The plans of `year` and `year − 1` (B1's unique year: at most two rows). */
async function readPlans(supabase: Supabase, year: number): Promise<PlanRecord[]> {
  const { data, error } = await supabase.from("budget_plans").select("id, year, status")
    .in("year", [year - 1, year]);
  if (error) throw Object.assign(new Error("budget: plan read failed"), { code: error.code });
  return data as PlanRecord[];
}

interface PreviousRefundRecord extends RefundRecord { budget_items: ItemRecord }

/** The previous year's plan's refunds with their items, every one (no year filter in the query:
 * which fall in the month is refund-year.ts's to say). */
function readPreviousRefunds(supabase: Supabase, previous: PlanRecord | undefined) {
  return previous === undefined ? Promise.resolve([]) : pages<PreviousRefundRecord>((from, to) =>
    supabase.from("budget_item_refunds")
      .select(`item_id, month, amount_minor, year_offset, budget_items!inner(${ITEM_COLUMNS})`)
      .eq("budget_items.plan_id", previous.id).order("id").range(from, to));
}

/** Earlier kept items, only for current-month ZALEGŁE. Page the joined item set, not every plan
 * year, and do not embed unbounded payments/refunds/pins. Level 4 pages those in 100-id batches;
 * monthItems remains the one status rule, including counted pieces and manual realisation. */
function readEarlierItems(supabase: Supabase, year: number, wanted: boolean) {
  return !wanted ? Promise.resolve([]) : pages<ItemRecord>((from, to) =>
    supabase.from("budget_items")
      .select("id, plan_id, name, kind, category_id, suggestion, budget_plans!inner(year), budget_item_realised(item_id)")
      .lt("budget_plans.year", year).eq("suggestion", false).order("id").range(from, to));
}

/** One month of the current plan, baseline and items; its screen owns the membership gate. */
export async function loadBudgetMonth(month: string): Promise<BudgetMonthData> {
  if (!isMonthKey(month)) throw new Error("budget: month must be YYYY-MM");
  const now = new Date();
  const today = warsawDate(now);
  const currentMonth = currentMonthKey(now);
  const supabase = await createClient();
  const reads = sharedReads(supabase);
  const year = Number(month.slice(0, 4));
  const monthNumber = Number(month.slice(5, 7));

  // Levels 1–2: exactly the month Miesiąc lists, sharing categories and accounts.
  const [plans, monthData] = await Promise.all([
    readPlans(supabase, year),
    loadMonth(month, {}, reads),
  ]);
  const plan = plans.find((row) => row.year === year) ?? null;
  const previous = plans.find((row) => row.year === year - 1);
  // The existing shared accounts read is unpaged. Refuse its cap instead of silently using a
  // truncated set of choices. Categories and transactions are already paged by loadMonth.
  if (monthData.accounts.length >= PAGE) throw new Error("budget: shared accounts reached the row cap");
  const base = { month, today, currentMonth, plan, monthData };
  const empty = {
    sides: [], lines: [], members: [], items: [], payments: [], refunds: [],
    pins: [], flags: [], itemRows: [], baseline: [],
  };
  if (plan === null && previous === undefined && month !== currentMonth) return assembleBudgetMonth({ ...base, ...empty });
  const transactionIds = plan === null ? [] : monthData.rows.map((row) => row.id);
  const planId = plan?.id ?? "";
  const ifPlan = <T>(read: () => Promise<T[]>): Promise<T[]> => plan === null ? Promise.resolve([]) : read();

  // Level 3. Foreign items are embedded on the month's pins (only to-one relationships).
  const [sides, lines, members, currentItems, monthPins, flags, baseline, previousRefunds, earlierItems] = await Promise.all([
    ifPlan(() => pages<SideRecord>((from, to) => supabase.from("budget_category_sides")
      .select("category_id, side").eq("plan_id", planId).order("category_id").range(from, to))),
    ifPlan(() => pages<LineRecord>((from, to) => supabase.from("budget_lines")
      .select("id, kind, category_id, budget_line_months(month, amount_minor, refund_minor)")
      .eq("plan_id", planId).order("id").range(from, to))),
    ifPlan(() => pages<{ category_id: string }>((from, to) => supabase.from("budget_drobne_members")
      .select("category_id").eq("plan_id", planId).order("category_id").range(from, to))),
    ifPlan(() => pages<ItemRecord>((from, to) => supabase.from("budget_items")
      .select(ITEM_COLUMNS).eq("plan_id", planId).order("id").range(from, to))),
    byIds<MonthPinRecord>(transactionIds, (ids, from, to) => supabase.from("budget_pins")
      .select(`transaction_id, part, item_id, budget_items(${ITEM_COLUMNS})`)
      .in("transaction_id", ids).order("id").range(from, to)),
    byIds<FlagRecord>(transactionIds, (ids, from, to) => supabase.from("budget_one_offs")
      .select("transaction_id, part").in("transaction_id", ids).order("id").range(from, to)),
    plan?.status === "approved" ? pages<BaselineRecord>((from, to) => supabase.from("budget_baseline")
      .select("source, side, amount_minor").eq("plan_id", planId).eq("month", monthNumber)
      .order("id").range(from, to)) : Promise.resolve([]),
    readPreviousRefunds(supabase, previous),
    readEarlierItems(supabase, year, month === currentMonth),
  ]);
  const items = new Map(currentItems.map((item) => [item.id, item]));
  // AC30a, §4.10: the previous year's kept items with a refund falling in the month, plan or not.
  for (const refund of previousRefunds) {
    const item = refund.budget_items;
    if (item.suggestion || items.has(item.id)) continue;
    const stored = { month: refund.month, amountMinor: refund.amount_minor, yearOffset: refund.year_offset };
    if (refundFallsIn(item.budget_plans.year, stored, year, monthNumber)) items.set(item.id, item);
    // §4.8/D-3: on the current month ZALEGŁE lists a *zwrot zaległy*, so a refund falling before this
    // month — in this year or the previous one — brings its item in too (the same read, no further
    // request); whether it is still owed is the item's progress, as for any item.
    else if (month === currentMonth
      && `${refundYear(item.budget_plans.year, stored)}-${String(refund.month).padStart(2, "0")}` < month) {
      items.set(item.id, item);
    }
  }
  // §4.8/D39/#199: supply every earlier kept item to the shared arrears rule, even if the
  // immediately preceding year has no plan. Settled ones are omitted by monthItems; old payments
  // and refunds change no current-month figure (assemble limits planned figures by plan year).
  for (const item of earlierItems) {
    if (!item.suggestion && !items.has(item.id)) items.set(item.id, item);
  }
  for (const pin of monthPins) {
    if (!items.has(pin.item_id)) items.set(pin.item_id, pin.budget_items);
  }
  const itemIds = [...items.keys()];
  if (plan === null && itemIds.length === 0) return assembleBudgetMonth({ ...base, ...empty });

  // Level 4: all progress inputs, across all dates/plans. The transactions query follows the
  // same FK as pins, but starts alongside pins instead of waiting to collect their ids.
  const [pins, payments, refunds, transactionChunks] = await Promise.all([
    byIds<PinRecord>(itemIds, (ids, from, to) => supabase.from("budget_pins")
      .select("transaction_id, part, item_id").in("item_id", ids).order("id").range(from, to)),
    byIds<AmountRecord>(itemIds, (ids, from, to) => supabase.from("budget_item_payments")
      .select("item_id, month, amount_minor").in("item_id", ids).order("id").range(from, to)),
    byIds<RefundRecord>(itemIds, (ids, from, to) => supabase.from("budget_item_refunds")
      .select("item_id, month, amount_minor, year_offset").in("item_id", ids).order("id").range(from, to)),
    byIds<TransactionRecord>(itemIds, (ids, from, to) => visibleTransactions(supabase.from("transactions")
      .select(`${TRANSACTION_COLUMNS}, budget_pins!inner(item_id)`))
      .in("budget_pins.item_id", ids).order("transaction_date_resolved", { ascending: false })
      .order("id", { ascending: false }).range(from, to)),
  ]);
  // One transaction may have parts pinned to items in different URL chunks. It is still one row
  // for expandSplits; pins themselves are unique because their item-id chunks are disjoint.
  const itemTransactions = new Map(transactionChunks.map((row) => [row.id, row]));
  const categoryFlags = categoryFlagsMap(monthData.categories);
  return assembleBudgetMonth({
    ...base, sides, lines, members, items: [...items.values()], payments, refunds, pins, flags, baseline,
    itemRows: [...itemTransactions.values()].map((row) => toListRow(row, categoryFlags)),
  });
}
