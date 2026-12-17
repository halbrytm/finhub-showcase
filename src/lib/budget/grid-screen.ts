import { planGrid, type GridLine, type PlanGrid } from "@shared/budget/grid.ts";
import {
  byItemOrder, byPlannedYearTotal, itemGridRows, type ItemGridRow, type ItemMonthCell, type ItemOrder,
} from "@shared/budget/grid-rows.ts";
import { DROBNE_LINE_KEY } from "@shared/budget/month.ts";
import { exactSum } from "@shared/budget/pieces.ts";
import type { Plan, PlanItem } from "@shared/budget/types.ts";
import { MINUS_SIGN, formatMagnitude, formatNet } from "@shared/money.ts";
import { polishPlural } from "@shared/plural.ts";
import { compareNames } from "@shared/text/names.ts";
import type { ColorGroup } from "@/components/category-drawer/colours";
import type { GridItemRecord, GridLineMonth, GridLineRecord, PlanGridData } from "./plan-grid";

// The step from the planning grid's stored rows to what the screen draws (spec §4.9, task E4; frames
// W1 `s4IVF`, W1c `Ji1bV`). Every figure is `planGrid`'s (`_shared/budget/grid.ts`) or
// `itemGridRows`' (`_shared/budget/grid-rows.ts`) as given, over the rows as stored or as the member
// has just typed them; this module only orders (`byPlannedYearTotal`; the item sections also by first or
// last payment, #214), labels and signs them.
//
// Signs (§4.8 last bullet, as on the month screen): `planGrid`'s figures are in each side's own
// orientation; expenses are drawn with a minus, inflows and refunds with a plus. Whole złoty, each
// figure rounded on its own after any sum was taken in grosze (/pm-cpo 2026-10-27, `money.ts`).

/** The rows the member may change on this screen: lines and items, as stored or as just typed. */
export interface GridState {
  lines: GridLineRecord[];
  items: GridItemRecord[];
}

export type { ItemOrder };

export const MONTH_LABELS = ["Sty", "Lut", "Mar", "Kwi", "Maj", "Cze", "Lip", "Sie", "Wrz", "Paź", "Lis", "Gru"];
/** The months as the toast and the item meta write them (W1: „kwi–cze”, „↪ zwrot w sty 2028”). */
export const MONTH_SHORT = ["sty", "lut", "mar", "kwi", "maj", "cze", "lip", "sie", "wrz", "paź", "lis", "gru"];

const CATEGORY_FORMS = { one: "kategoria", few: "kategorie", many: "kategorii" };
const MONTH_FORMS_GENITIVE = { one: "miesiąca", few: "miesięcy", many: "miesięcy" };

/** A grid figure: `−3 000`, `+320`, `0` (W1: no currency in the cells). */
export function gridAmount(signedMinor: number): string {
  if (Math.abs(signedMinor) < 50) return "0";
  return `${signedMinor < 0 ? MINUS_SIGN : "+"}${formatMagnitude(signedMinor, { wholeUnits: true })}`;
}

/** A card's figure: `−93 160 zł`. */
export function cardAmount(signedMinor: number): string {
  return formatNet(signedMinor, "PLN", { wholeUnits: true });
}

/** „Skopiowano −800 do 3 miesięcy (kwi–cze).” (frame W1, `SlbZu`). `months` ascending. */
export function filledToast(signedMinor: number, months: readonly number[]): string {
  const first = MONTH_SHORT[(months[0] as number) - 1];
  const last = MONTH_SHORT[(months[months.length - 1] as number) - 1];
  const range = months.length === 1 ? first : `${first}–${last}`;
  return `Skopiowano ${gridAmount(signedMinor)} do ${months.length} ${polishPlural(months.length, MONTH_FORMS_GENITIVE)} (${range}).`;
}

/** The current plan as `planGrid` reads it, from the stored rows and what was just typed. */
export function planOf(data: PlanGridData, state: GridState): Plan {
  const asItem = (item: GridItemRecord): PlanItem => ({
    id: item.id, kind: item.kind, categoryId: item.categoryId, suggestion: item.suggestion,
    payments: item.payments, refunds: item.refunds,
  });
  return {
    year: data.year,
    sides: new Map(data.sides),
    lines: state.lines.map((line) => ({
      kind: line.kind,
      categoryId: line.categoryId,
      months: line.months.map((month) => ({ amountMinor: month.amountMinor, refundMinor: month.refundMinor })),
    })),
    drobneMembers: data.members,
    items: state.items.map(asItem),
    previousPlanItems: data.previousItems.map(asItem),
    categories: data.categories.map((category) => ({ id: category.id, active: category.active })),
  };
}

/** One line row (and, on a refunded line, its „↳ zwrot” row). */
export interface LineRowView {
  /** The line's key in `planGrid` (category id or `DROBNE_LINE_KEY`). */
  key: string;
  /** `budget_lines.id`. */
  lineId: string;
  kind: "category" | "drobne";
  side: "wydatki" | "przychody";
  name: string;
  /** The dot's colour group; Drobne's is the neutral grey of W1 (`#B3AD99`). */
  group: ColorGroup;
  meta: string;
  /** amount(m) in the side's orientation, as stored. */
  amount: number[];
  amountEdited: boolean[];
  amountTotal: number;
  /** The refund row, on a refunded line only. */
  refund: { values: number[]; edited: boolean[]; total: number; meta: string } | null;
  /** Planned net for the year: what the row's place is decided by (AC57a). */
  plannedTotal: number;
  /** Drobne's members (W1c), by the year before's total, largest first; `null` for a category. */
  members: { categoryId: string; name: string; previousTotal: number | null }[] | null;
}

/** One item row. */
export interface ItemRowView {
  key: string;
  itemId: string;
  name: string;
  meta: string;
  kind: "wydatek" | "wplyw";
  suggestion: boolean;
  fromPreviousYear: boolean;
  months: ItemMonthCell[];
  totalMinor: number;
  /** The item's first and last payment months (`paymentMonthIndex`), or `null` with no payment (#214). */
  firstPaymentIndex: number | null;
  lastPaymentIndex: number | null;
  /** The stored item, for the writes; `null` for a previous year's item (not edited here). */
  record: GridItemRecord | null;
}

export interface GridView {
  grid: PlanGrid;
  expenseLines: LineRowView[];
  inflowLines: LineRowView[];
  expenseItems: ItemRowView[];
  inflowItems: ItemRowView[];
  /** Σ of the *Wydatki* lines' planned net per month (W1 „Linie razem”), *Wydatki* orientation. */
  linesTotal: { months: number[]; total: number };
  /** Σ of the kept *wydatek* items' payments − refunds per month (W1 „Pozycje razem”). */
  expenseItemsTotal: { months: number[]; total: number };
  /** Σ of the kept *wpływ* items' payments per month. */
  inflowItemsTotal: { months: number[]; total: number };
  /** The month whose net is lowest, January first on a tie (W1 „Najsłabszy miesiąc”). */
  weakest: { month: number; netMinor: number };
  /** Suggestions not yet decided (W1 „{n} propozycje z {Y−1} do decyzji”). */
  suggestions: number;
  /** The active categories on the *poza planem* side of this plan, in the app's name order (frame
   * W1d, the „Poza planem” group): names only, in no figure (AC12). */
  outsidePlan: { categoryId: string; name: string }[];
}

function lineMeta(data: PlanGridData, record: GridLineRecord, line: GridLine): string {
  if (line.kind === "drobne") {
    const count = data.members.length;
    return `${count} ${polishPlural(count, CATEGORY_FORMS)} · ${record.mode === "last_year" ? "jak w zeszłym roku" : "średnia"}`;
  }
  if (line.retired) return "wycofana · do końca roku";
  if (record.refund !== null) return `refundowana ${record.refund.percent}% · po ${record.refund.delay} mies.`;
  return record.mode === "last_year" ? "jak w zeszłym roku" : `średnia z ${data.year - 1}`;
}

function refundMeta(percent: number, delay: number): string {
  if (delay === 0) return `${percent}% kwoty z tego miesiąca`;
  if (delay === 1) return `${percent}% kwoty sprzed miesiąca`;
  return `${percent}% kwoty sprzed ${delay} miesięcy`;
}

/** What the grid draws: `planGrid`'s figures and every row, in each section's order (AC57a); the two
 * item sections in `itemOrder` (#214, „suma” by default). */
export function gridView(data: PlanGridData, state: GridState, itemOrder: ItemOrder = "total"): GridView {
  const grid = planGrid(planOf(data, state));
  const names = new Map(data.categories.map((category) => [category.id, category]));
  const nameOf = (id: string | null) => (id === null ? "" : names.get(id)?.name ?? "");
  const memberTotals = new Map(data.memberTotals);
  const records = new Map(state.lines.map((line) => [line.kind === "drobne" ? DROBNE_LINE_KEY : line.categoryId, line]));

  const lineRow = (line: GridLine): LineRowView => {
    const record = records.get(line.key);
    if (record === undefined) throw new Error("budget: a grid line has no stored line");
    const months: GridLineMonth[] = record.months;
    const members = line.members === null ? null : byPlannedYearTotal(
      line.members.map((member) => ({
        categoryId: member.categoryId,
        name: nameOf(member.categoryId),
        previousTotal: memberTotals.get(member.categoryId) ?? null,
      })),
      { total: (member) => member.previousTotal ?? 0, counts: () => true, name: (member) => member.name },
      compareNames,
    );
    return {
      key: line.key,
      lineId: record.id,
      kind: line.kind,
      side: line.side,
      name: line.kind === "drobne" ? "Drobne wydatki" : nameOf(line.categoryId),
      group: line.kind === "drobne" ? "nieskat" : names.get(line.categoryId ?? "")?.colorGroup ?? "neutral",
      meta: lineMeta(data, record, line),
      amount: line.amount.months,
      amountEdited: months.map((month) => month.edited),
      amountTotal: line.amount.totalMinor,
      refund: record.refund === null ? null : {
        values: line.refund.months,
        edited: months.map((month) => month.refundEdited),
        total: line.refund.totalMinor,
        meta: refundMeta(record.refund.percent, record.refund.delay),
      },
      plannedTotal: line.planned.totalMinor,
      members,
    };
  };
  const lineOrder = (lines: readonly LineRowView[]) => byPlannedYearTotal(
    lines, { total: (line) => line.plannedTotal, counts: () => true, name: (line) => line.name }, compareNames);

  const items = new Map([...state.items, ...data.previousItems].map((item) => [item.id, item]));
  const itemRow = (row: ItemGridRow): ItemRowView => {
    const item = items.get(row.itemId) as GridItemRecord;
    const category = nameOf(row.categoryId);
    const kind = row.kind === "wydatek" ? "wydatek" : "wpływ";
    const next = row.nextYearRefundMonth === null ? ""
      : ` · ↪ zwrot w ${MONTH_SHORT[row.nextYearRefundMonth - 1]} ${data.year + 1}`;
    return {
      key: row.itemId,
      itemId: row.itemId,
      name: row.fromPreviousYear ? `${item.name} · z planu ${row.planYear}` : item.name,
      // Suggestions' Zachowaj / Odrzuć are E5's (frame W1 draws them in this line).
      meta: row.suggestion ? `propozycja z ${data.year - 1}` : `${kind} · ${category}${next}`,
      kind: row.kind,
      suggestion: row.suggestion,
      fromPreviousYear: row.fromPreviousYear,
      months: row.months,
      totalMinor: row.totalMinor,
      firstPaymentIndex: row.firstPaymentIndex,
      lastPaymentIndex: row.lastPaymentIndex,
      record: row.fromPreviousYear ? null : item,
    };
  };
  const itemRows = itemGridRows(
    data.year,
    state.items.map((item) => ({ ...item })),
    data.previousItems.map((item) => ({ ...item })),
  ).map(itemRow);
  const sortItems = (rows: readonly ItemRowView[]) => byItemOrder(itemOrder, rows, {
    total: (row) => row.totalMinor,
    counts: (row) => !row.suggestion,
    name: (row) => row.name,
    firstPayment: (row) => row.firstPaymentIndex,
    lastPayment: (row) => row.lastPaymentIndex,
  }, compareNames);

  const expenseLines = lineOrder(grid.expenseLines.map(lineRow));
  const linesMonths = Array.from({ length: 12 }, (_, index) =>
    exactSum(grid.expenseLines.map((line) => line.planned.months[index] as number)));
  const expenseItemsMonths = grid.itemExpensePayments.months.map((paid, index) =>
    exactSum([paid, 0 - (grid.itemExpenseRefunds.months[index] as number)]));

  let weakest = { month: 1, netMinor: grid.net.months[0] as number };
  grid.net.months.forEach((netMinor, index) => {
    if (netMinor < weakest.netMinor) weakest = { month: index + 1, netMinor };
  });

  return {
    grid,
    expenseLines,
    inflowLines: lineOrder(grid.inflowLines.map(lineRow)),
    expenseItems: sortItems(itemRows.filter((row) => row.kind === "wydatek")),
    inflowItems: sortItems(itemRows.filter((row) => row.kind === "wplyw")),
    linesTotal: { months: linesMonths, total: exactSum(linesMonths) },
    expenseItemsTotal: { months: expenseItemsMonths, total: exactSum(expenseItemsMonths) },
    inflowItemsTotal: { months: grid.itemInflowPayments.months, total: grid.itemInflowPayments.totalMinor },
    weakest,
    suggestions: state.items.filter((item) => item.suggestion).length,
    outsidePlan: data.sides
      .filter(([categoryId, side]) => side === "poza_planem" && names.get(categoryId)?.active === true)
      .map(([categoryId]) => ({ categoryId, name: nameOf(categoryId) }))
      .sort((a, b) => compareNames(a.name, b.name)),
  };
}
