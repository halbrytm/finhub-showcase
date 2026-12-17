import { budgetMonthView, type BudgetMonthView } from "@shared/budget/month.ts";
import { monthItems, type MonthItemView, type YearItem } from "@shared/budget/items.ts";
import { exactSum } from "@shared/budget/pieces.ts";
import type { CountedSide, ItemKind, Pin, Plan, Side } from "@shared/budget/types.ts";
import type { ListRow } from "@shared/transactions/filter.ts";
import type { MonthData } from "@/lib/transakcje/data";

// Row contracts: 20261023100000_budget_plans.sql §1,
// 20261024100000_budget_pins.sql §1, 20261024110000_budget_approval.sql §1.
// This module only assembles stored rows; the shared functions decide what counts.
export interface PlanRecord { id: string; year: number; status: "draft" | "approved" }
export interface SideRecord { category_id: string; side: Side }
export interface LineRecord {
  id: string;
  kind: "category" | "drobne";
  category_id: string | null;
  budget_line_months: { month: number; amount_minor: number; refund_minor: number }[];
}
export interface ItemRecord {
  id: string;
  plan_id: string;
  name: string;
  kind: ItemKind;
  category_id: string;
  suggestion: boolean;
  budget_plans: { year: number };
  /** The hand mark (package 6, 20261028120000_budget_item_realised.sql); absent or null: not marked. */
  budget_item_realised?: { item_id: string } | null;
}
export interface AmountRecord { item_id: string; month: number; amount_minor: number }
/** A refund row with B7's `year_offset` (20261027130000), read through `refund-year.ts`. Always
 * selected by the loader; absent means 0, the column's default. */
export interface RefundRecord extends AmountRecord { year_offset?: 0 | 1 }
export interface PinRecord { transaction_id: string; part: string | null; item_id: string }
export interface MonthPinRecord extends PinRecord { budget_items: ItemRecord }
export interface FlagRecord { transaction_id: string; part: string | null }
export interface BaselineRecord {
  source: "line" | "line_refund" | "item_payment" | "item_refund";
  side: CountedSide;
  amount_minor: number;
}
export interface BaselineFigures {
  plannedExpensesMinor: number;
  plannedInflowsMinor: number;
}

export interface BudgetMonthData {
  state: "no-plan" | "draft" | "approved";
  month: string;
  today: string;
  currentMonth: string;
  plan: PlanRecord | null;
  /** Exactly budgetMonthView's output; null means no plan and no figures. */
  view: BudgetMonthView | null;
  /** Null for a draft, no plan, or a mixed-currency month (no figures, §8). */
  baseline: BaselineFigures | null;
  /** monthItems' answer over the items read: previous-year refunds (AC30a) also without a plan,
   * and on the current month earlier kept items for ZALEGŁE (#189, #199). */
  items: MonthItemView[];
  /** Names are display metadata, deliberately absent from the pure PlanItem contract. */
  itemNames: Record<string, string>;
  /** Transakcje's unmodified month, including choices for drawing categories/accounts. */
  monthData: MonthData;
}

export interface AssemblyInput {
  month: string;
  today: string;
  currentMonth: string;
  plan: PlanRecord | null;
  monthData: MonthData;
  sides: readonly SideRecord[];
  lines: readonly LineRecord[];
  members: readonly { category_id: string }[];
  /** Current-plan items, previous-year refunds (AC30a), earlier kept items for current-month
   * ZALEGŁE, and foreign-plan items named by the month's pins. */
  items: readonly ItemRecord[];
  payments: readonly AmountRecord[];
  refunds: readonly RefundRecord[];
  pins: readonly PinRecord[];
  flags: readonly FlagRecord[];
  /** Visible transactions of every pin of those items, on any date. */
  itemRows: readonly ListRow[];
  baseline: readonly BaselineRecord[];
}

function amountsByItem<R extends AmountRecord, A>(rows: readonly R[], amount: (row: R) => A) {
  const result = new Map<string, A[]>();
  for (const row of rows) {
    const list = result.get(row.item_id) ?? [];
    list.push(amount(row));
    result.set(row.item_id, list);
  }
  return result;
}

/** B2's frozen side and source alone determine the baseline; no current entity is consulted. */
export function baselineFigures(rows: readonly BaselineRecord[]): BaselineFigures {
  const planned = (side: CountedSide) => exactSum(rows
    .filter((row) => row.side === side)
    .map((row) => (row.source === "line_refund" || row.source === "item_refund")
      ? -row.amount_minor : row.amount_minor));
  return { plannedExpensesMinor: planned("wydatki"), plannedInflowsMinor: planned("przychody") };
}

/** No I/O or clock: constructs the shared inputs and returns their answers unchanged. */
export function assembleBudgetMonth(input: AssemblyInput): BudgetMonthData {
  const common = {
    month: input.month, today: input.today, currentMonth: input.currentMonth,
    plan: input.plan, monthData: input.monthData,
  };
  const payments = amountsByItem(input.payments, (row) => ({
    month: row.month, amountMinor: row.amount_minor,
  }));
  const refunds = amountsByItem(input.refunds, (row) => ({
    month: row.month, amountMinor: row.amount_minor, yearOffset: row.year_offset,
  }));
  const items: YearItem[] = input.items.map((row) => ({
    planYear: row.budget_plans.year,
    item: {
      id: row.id, kind: row.kind, categoryId: row.category_id, suggestion: row.suggestion,
      payments: payments.get(row.id) ?? [], refunds: refunds.get(row.id) ?? [],
    },
    realisedByHand: (row.budget_item_realised ?? null) !== null,
  }));
  const byId = new Map(items.map((entry) => [entry.item.id, entry.item]));
  const pins: Pin[] = input.pins.map((row) => {
    const item = byId.get(row.item_id);
    if (!item) throw new Error("budget: pin references an unread item");
    return { transactionId: row.transaction_id, part: row.part, itemId: row.item_id, itemKind: item.kind };
  });
  const year = Number(input.month.slice(0, 4));
  const month = Number(input.month.slice(5, 7));
  const listed = monthItems({ year, month, today: input.today, items, pins, rows: input.itemRows });
  const itemNames = Object.fromEntries(input.items.map((row) => [row.id, row.name]));
  if (input.plan === null) {
    return { ...common, state: "no-plan", view: null, baseline: null, items: listed, itemNames };
  }
  const currentIds = new Set(input.items.filter((row) => row.plan_id === input.plan!.id).map((row) => row.id));
  const plan: Plan = {
    year: input.plan.year,
    sides: new Map(input.sides.map((row) => [row.category_id, row.side])),
    lines: input.lines.map((row) => {
      const months = [...row.budget_line_months].sort((a, b) => a.month - b.month);
      if (months.length !== 12 || months.some((entry, index) => entry.month !== index + 1)) {
        throw new Error("budget: a stored line must have January through December");
      }
      return {
        kind: row.kind, categoryId: row.category_id,
        months: months.map((entry) => ({ amountMinor: entry.amount_minor, refundMinor: entry.refund_minor })),
      };
    }),
    drobneMembers: input.members.map((row) => row.category_id),
    items: items.filter((entry) => currentIds.has(entry.item.id)).map((entry) => entry.item),
    // Every read item of the year before; budgetMonthView counts only their refunds falling in m.
    previousPlanItems: items.filter((entry) => entry.planYear === year - 1).map((entry) => entry.item),
    categories: input.monthData.categories.map((row) => ({ id: row.id, active: row.active })),
  };
  const view = budgetMonthView({
    plan, month, rows: input.monthData.rows, pins,
    flags: input.flags.map((row) => ({ transactionId: row.transaction_id, part: row.part })),
  });
  return {
    ...common, state: input.plan.status, view,
    baseline: input.plan.status === "approved" && view.figures.kind !== "mixed-currencies"
      ? baselineFigures(input.baseline) : null,
    items: listed,
    itemNames,
  };
}
