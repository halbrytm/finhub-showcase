import { yearBaseNets } from "@shared/budget/grid-rows.ts";
import type { ItemKind, ItemRefund, LineMode, LineRefund, Side } from "@shared/budget/types.ts";
import { toColorGroup, type ColorGroup } from "@/components/category-drawer/colours";
import { readCategoryChoices, type DrawerCategory } from "@/lib/transakcje/category-choices";
import { readCategories, type Supabase } from "@/lib/transakcje/data";
import { readItems, readMembers, readPlanLines, readPrefillContext, readSides } from "./data";

// The planning grid's read (spec §4.9, task E4; frame W1 `s4IVF`): one plan's stored rows, as they
// are, for the screen to hand to `planGrid` (`_shared/budget/grid.ts`) and `itemGridRows`
// (`_shared/budget/grid-rows.ts`). Every read is B4b's / B5b's own (`data.ts`) under the member's own
// session and RLS; nothing here computes a figure but the Drobne members' reference totals, which are
// `yearBaseNets` over `readPrefillContext`'s previous-year input — the input the prefill reads.
//
// Levels, after the caller's requireMember():
//   1. budget_plans (every year: at most 101, B1's unique year and 2000–2100 check);
//   2. the plan's sides, lines with their months, Drobne members, items with payments and refunds;
//      categories; the previous year's plan's items (for their refunds falling in this year, AC57d);
//   3. only when the plan has Drobne members: `readPrefillContext` (the year before's transactions,
//      pins, flags and sides), for the greyed totals of an expanded Drobne (§4.9, W1c).
// Task E5 adds, in level 2, what the panels need (`panel`): the item form's category choices
// (`readCategoryChoices`, as every screen that opens a category sheet reads them with its own render,
// #119) and each item's number of pins, which the delete confirmation names (§4.10; „Odrzuć” on a
// suggestion is a delete). Read with the grid so that a panel opens at once and without a network.

/** One month of a stored line, with both hand-edit flags (B1's `budget_line_months`). */
export interface GridLineMonth {
  amountMinor: number;
  refundMinor: number;
  edited: boolean;
  refundEdited: boolean;
}

/** A stored line. */
export interface GridLineRecord {
  /** `budget_lines.id`: what the grid's writes name. */
  id: string;
  kind: "category" | "drobne";
  categoryId: string | null;
  mode: LineMode;
  refund: LineRefund | null;
  /** Twelve, January first. */
  months: GridLineMonth[];
}

/** A stored item, with its name. */
export interface GridItemRecord {
  id: string;
  name: string;
  kind: ItemKind;
  categoryId: string;
  suggestion: boolean;
  payments: { month: number; amountMinor: number }[];
  refunds: ItemRefund[];
}

export interface GridCategory {
  id: string;
  name: string;
  active: boolean;
  colorGroup: ColorGroup;
}

/** Everything the planning screen of one year draws from. Serialisable: it crosses to the client. */
export interface PlanGridData {
  planId: string;
  year: number;
  status: "draft" | "approved";
  /** Every year with a plan, ascending (§4.10: the year switch lists years with a plan only). */
  years: number[];
  categories: GridCategory[];
  /** `[categoryId, side]` of every category in this plan. */
  sides: [string, Side][];
  /** Drobne's members (`budget_drobne_members`). */
  members: string[];
  lines: GridLineRecord[];
  items: GridItemRecord[];
  /** The previous year's plan's items; `itemGridRows` keeps the kept *wydatek*s with a refund
   * falling in this year. Empty with no plan for the year before. */
  previousItems: GridItemRecord[];
  /** `[categoryId, total]`: each Drobne member's base net over the year before, in its side's
   * orientation; `null` when that year cannot be summed (rows in another currency, or nothing to
   * read). */
  memberTotals: [string, number | null][];
  /** What the panels (task E5: W2, W5, „Odrzuć”) read. Absent only where a caller built the data
   * without it; the screen then offers no category to pick and names no pins. */
  panel?: PlanPanelData;
}

/** The item form's categories and the delete confirmation's pin counts (task E5). */
export interface PlanPanelData {
  /** Every active category, by name (the item form's category sheet). */
  categories: DrawerCategory[];
  /** At most eight ids of `categories`, most used first (Najczęstsze). */
  frequent: string[];
  /** `[itemId, pins]` for every item of this plan with at least one pin (B3a's `budget_pins`). */
  pinCounts: [string, number][];
}

const PAGE = 1000;

/** How many pins each item of the plan has: every pin row of the plan's items, paged (an item may
 * have more pins than one page holds). Joined by plan, as `readItems` reads payments. */
async function readPinCounts(supabase: Supabase, planId: string): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase.from("budget_pins")
      .select("id, item_id, budget_items!inner(plan_id)")
      .eq("budget_items.plan_id", planId).order("id").range(from, from + PAGE - 1);
    if (error) throw Object.assign(new Error("budget: pins read failed"), { code: error.code });
    const rows = (data ?? []) as unknown as { item_id: string }[];
    for (const row of rows) counts.set(row.item_id, (counts.get(row.item_id) ?? 0) + 1);
    if (rows.length < PAGE) return counts;
  }
}

function itemsOf(items: Awaited<ReturnType<typeof readItems>>): GridItemRecord[] {
  return items.map((item) => ({
    id: item.id,
    name: item.name,
    kind: item.kind,
    categoryId: item.categoryId,
    suggestion: item.suggestion,
    payments: item.payments.map((payment) => ({ month: payment.month, amountMinor: payment.amountMinor })),
    refunds: item.refunds.map((refund) => ({
      month: refund.month, amountMinor: refund.amountMinor, yearOffset: refund.yearOffset ?? 0,
    })),
  }));
}

/** The plan of `year` as the grid draws it, or `null` when that year has no plan. */
export async function loadPlanGrid(supabase: Supabase, year: number, now: Date = new Date()): Promise<PlanGridData | null> {
  const { data, error } = await supabase.from("budget_plans").select("id, year, status").order("year");
  // Database messages can quote values: expose only the code, as budget/month.ts does.
  if (error) throw Object.assign(new Error("budget: plans read failed"), { code: error.code });
  const plans = (data ?? []) as { id: string; year: number; status: "draft" | "approved" }[];
  const plan = plans.find((entry) => entry.year === year);
  if (plan === undefined) return null;
  const previous = plans.find((entry) => entry.year === year - 1);

  const membersRead = readMembers(supabase, plan.id);
  const [sides, lines, members, items, categories, previousItems, memberTotals, choices, pinCounts] = await Promise.all([
    readSides(supabase, plan.id),
    readPlanLines(supabase, plan.id),
    membersRead,
    readItems(supabase, plan.id),
    readCategories(supabase),
    previous ? readItems(supabase, previous.id) : Promise.resolve([]),
    membersRead.then(async (ids) => {
      if (ids.length === 0) return new Map<string, number | null>();
      const loaded = await readPrefillContext(supabase, year, now);
      if (!loaded.ok) return new Map<string, number | null>(ids.map((id) => [id, null]));
      return yearBaseNets(loaded.context.previousYear, year - 1, ids);
    }),
    readCategoryChoices(supabase, now),
    readPinCounts(supabase, plan.id),
  ]);

  return {
    planId: plan.id,
    year,
    status: plan.status,
    years: plans.map((entry) => entry.year),
    categories: categories.map((row) => ({
      id: row.id, name: row.name, active: row.active, colorGroup: toColorGroup(row.color_group),
    })),
    sides: [...sides.entries()],
    members,
    lines: lines.map((line) => ({
      id: line.id,
      kind: line.kind,
      categoryId: line.categoryId,
      mode: line.mode,
      refund: line.refund,
      months: line.months.map((month) => ({
        amountMinor: month.amountMinor,
        refundMinor: month.refundMinor,
        edited: month.edited,
        refundEdited: month.refundEdited,
      })),
    })),
    items: itemsOf(items),
    previousItems: itemsOf(previousItems),
    memberTotals: [...memberTotals.entries()],
    panel: { categories: choices.categories, frequent: choices.frequent, pinCounts: [...pinCounts.entries()] },
  };
}
