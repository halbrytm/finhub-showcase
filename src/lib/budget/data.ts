import { warsawDate } from "@shared/calendar.ts";
import type { PrefillContext } from "@shared/budget/prefill.ts";
import { newCategorySide, seedSides } from "@shared/budget/sides.ts";
import type {
  Flag, ItemKind, LineMode, Pin, PlanLineMonth, PreviousPlan, PreviousPlanLine,
  PreviousPlanItem, Side,
} from "@shared/budget/types.ts";
import {
  loadChoices, categoryFlagsMap, readTransactions, toListRow, type Supabase,
} from "@/lib/transakcje/data";

// Column contracts: B1 20261023100000 §1; B3a 20261024100000 §1.
// No service client: every read uses the caller's session and the existing RLS policies.
const WINDOW = 1000;

interface ReadResult {
  data: unknown[] | null;
  error: { code?: string } | null;
}

async function pages<T>(read: (from: number, to: number) => PromiseLike<ReadResult>): Promise<T[]> {
  const rows: T[] = [];
  for (let offset = 0; ; offset += WINDOW) {
    const { data, error } = await read(offset, offset + WINDOW - 1);
    if (error) throw Object.assign(new Error("budget: read failed"), { code: error.code });
    const window = data as T[];
    rows.push(...window);
    if (window.length < WINDOW) return rows;
  }
}

/** A plan's category sides (`budget_category_sides`), paged. */
export async function readSides(supabase: Supabase, planId: string): Promise<Map<string, Side>> {
  const rows = await pages<{ category_id: string; side: Side }>((from, to) =>
    supabase.from("budget_category_sides").select("category_id, side").eq("plan_id", planId)
      .order("category_id").range(from, to),
  );
  return new Map(rows.map((row) => [row.category_id, row.side]));
}

/** A plan's Drobne members, paged (one per category, so it can pass 1000 only with that many). */
export async function readMembers(supabase: Supabase, planId: string): Promise<string[]> {
  const rows = await pages<{ category_id: string }>((from, to) =>
    supabase.from("budget_drobne_members").select("category_id").eq("plan_id", planId)
      .order("category_id").range(from, to),
  );
  return rows.map((row) => row.category_id);
}

interface MonthRecord {
  month: number;
  amount_minor: number;
  refund_minor: number;
  edited: boolean;
  refund_edited: boolean;
}

interface LineRecord {
  id: string;
  kind: "category" | "drobne";
  category_id: string | null;
  mode: LineMode;
  refunded: boolean;
  refund_percent: number | null;
  refund_delay: number | null;
  budget_line_months: MonthRecord[];
}

export interface StoredLine extends PreviousPlanLine {
  id: string;
  months: PlanLineMonth[];
}

/** Parent lines are paged; each embed is bounded to 12 by its PK and month check (B1).
 * The embed's order is explicit both in PostgREST and when mapping the array. */
export async function readPlanLines(supabase: Supabase, planId: string): Promise<StoredLine[]> {
  const rows = await pages<LineRecord>((from, to) =>
    supabase.from("budget_lines")
      .select("id, kind, category_id, mode, refunded, refund_percent, refund_delay, budget_line_months(month, amount_minor, refund_minor, edited, refund_edited)")
      .eq("plan_id", planId).order("id")
      .order("month", { referencedTable: "budget_line_months" }).range(from, to),
  );
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    categoryId: row.category_id,
    mode: row.mode,
    refund: row.refunded ? { percent: row.refund_percent!, delay: row.refund_delay! } : null,
    months: [...row.budget_line_months].sort((a, b) => a.month - b.month).map((m) => ({
      amountMinor: m.amount_minor, refundMinor: m.refund_minor,
      edited: m.edited, refundEdited: m.refund_edited,
    })),
  }));
}

interface ItemRecord {
  id: string;
  name: string;
  kind: ItemKind;
  category_id: string;
  suggestion: boolean;
}

interface ItemAmountRecord {
  item_id: string;
  month: number;
  amount_minor: number;
  /** budget_item_refunds only (B7, 20261027130000). */
  year_offset?: 0 | 1;
}

/** A plan's items with their payments and refunds (a refund's `yearOffset` included). */
export async function readItems(supabase: Supabase, planId: string): Promise<PreviousPlanItem[]> {
  const [items, payments, refunds] = await Promise.all([
    pages<ItemRecord>((from, to) => supabase.from("budget_items")
      .select("id, name, kind, category_id, suggestion").eq("plan_id", planId)
      .order("id").range(from, to)),
    // No limit on payments per item (§4.5), so an embed could itself exceed 1000.
    // Join-filter by plan instead of putting an unbounded list of item ids in a URL.
    ...([
      ["budget_item_payments", "item_id, month, amount_minor"],
      ["budget_item_refunds", "item_id, month, amount_minor, year_offset"],
    ] as const).map(([table, columns]) =>
      pages<ItemAmountRecord>((from, to) => supabase.from(table)
        .select(`${columns}, budget_items!inner(plan_id)`)
        .eq("budget_items.plan_id", planId).order("id").range(from, to)),
    ),
  ]);
  const amounts = <A>(rows: ItemAmountRecord[], amount: (row: ItemAmountRecord) => A) => {
    const byItem = new Map<string, A[]>();
    for (const row of rows) {
      const list = byItem.get(row.item_id) ?? [];
      list.push(amount(row));
      byItem.set(row.item_id, list);
    }
    return byItem;
  };
  const paid = amounts(payments!, (row) => ({ month: row.month, amountMinor: row.amount_minor }));
  const returned = amounts(refunds!, (row) => ({
    month: row.month, amountMinor: row.amount_minor, yearOffset: row.year_offset,
  }));
  return items.map((row) => ({
    id: row.id, name: row.name, kind: row.kind, categoryId: row.category_id,
    suggestion: row.suggestion, payments: paid.get(row.id) ?? [], refunds: returned.get(row.id) ?? [],
  }));
}

async function readMarks(supabase: Supabase): Promise<{ pins: Pin[]; flags: Flag[] }> {
  const [pins, flags] = await Promise.all([
    pages<{ transaction_id: string; part: string | null; item_id: string; budget_items: { kind: ItemKind } }>(
      (from, to) => supabase.from("budget_pins")
        .select("transaction_id, part, item_id, budget_items(kind)").order("id").range(from, to),
    ),
    pages<{ transaction_id: string; part: string | null }>((from, to) => supabase.from("budget_one_offs")
      .select("transaction_id, part").order("id").range(from, to)),
  ]);
  return {
    pins: pins.map((p) => ({
      transactionId: p.transaction_id, part: p.part, itemId: p.item_id, itemKind: p.budget_items.kind,
    })),
    flags: flags.map((f) => ({ transactionId: f.transaction_id, part: f.part })),
  };
}

export type PrefillRead =
  | {
      ok: true;
      context: PrefillContext;
      /** null means creating; otherwise editing uses this plan's stored sides and members. */
      planId: string | null;
      sides: Map<string, Side>;
      /** Y's members, to pass to prefillLine's Drobne request in part 2. */
      drobneMembers: string[];
      missingSeedNames: string[];
      /** Y−1 has no plan and no visible transaction in [Y−1-01-01, Y-01-01): a re-prefill of an
       * existing line would have nothing to read and would write zeros over it (#168). */
      previousYearEmpty: boolean;
    }
  | { ok: false; reason: "no-complete-months" };

/** B4b brief, decision 3: the shared loader for creation and part 2's line re-prefill. */
export async function readPrefillContext(supabase: Supabase, year: number, now: Date): Promise<PrefillRead> {
  const today = warsawDate(now);
  // At most 101 plans, enforced by B1's unique year and 2000–2100 check.
  const { data, error } = await supabase.from("budget_plans").select("id, year")
    .lte("year", year).order("year", { ascending: false });
  if (error) throw Object.assign(new Error("budget: plans read failed"), { code: error.code });
  const plans = data as { id: string; year: number }[];
  const current = plans.find((p) => p.year === year);
  const previous = plans.find((p) => p.year === year - 1);
  const earlier = plans.find((p) => p.year < year);
  if (!previous && `${year - 1}-01` >= today.slice(0, 7)) {
    return { ok: false, reason: "no-complete-months" };
  }

  const sourceId = current?.id ?? earlier?.id;
  const [choices, inherited, members, previousSides, previousLines, previousMembers, items, rows, marks] =
    await Promise.all([
      loadChoices(supabase),
      sourceId ? readSides(supabase, sourceId) : new Map<string, Side>(),
      current ? readMembers(supabase, current.id) : previous ? readMembers(supabase, previous.id) : [],
      previous ? readSides(supabase, previous.id) : new Map<string, Side>(),
      previous ? readPlanLines(supabase, previous.id) : [],
      previous ? readMembers(supabase, previous.id) : [],
      previous ? readItems(supabase, previous.id) : [],
      readTransactions(supabase, (q) => q.gte("transaction_date_resolved", `${year - 1}-01-01`)
        .lt("transaction_date_resolved", `${year}-01-01`)),
      readMarks(supabase),
    ]);

  const seeded = sourceId ? null : seedSides(choices.categories);
  const sides = seeded?.sides ?? new Map(choices.categories.map((c) => [
    c.id, inherited.get(c.id) ?? newCategorySide(c),
  ]));
  // A sparse previous plan (e.g. B6's retired categories) still needs a side for every piece.
  const pieceSides = new Map(sides);
  for (const [id, side] of previousSides) pieceSides.set(id, side);
  const memberSet = new Set(members);
  const previousPlan: PreviousPlan | null = previous ? {
    year: year - 1, lines: previousLines, drobneMembers: previousMembers, items,
  } : null;
  const categoryFlags = categoryFlagsMap(choices.categories);
  return {
    ok: true, planId: current?.id ?? null, sides, drobneMembers: members,
    missingSeedNames: seeded?.missingSeedNames ?? [],
    previousYearEmpty: previous === undefined && rows.length === 0,
    context: {
      year, today, previousPlan,
      previousYear: { rows: rows.map((row) => toListRow(row, categoryFlags)), ...marks, sides: pieceSides },
      categories: choices.categories.filter((c) => c.active || memberSet.has(c.id))
        .map((c) => ({ id: c.id, side: sides.get(c.id)! })),
    },
  };
}
