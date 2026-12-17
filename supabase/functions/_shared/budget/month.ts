/**
 * The budget's month (.ai/specs/2026-10-19-budget-2027.md §4.4, §4.6, §4.8; task B5a): the
 * figures of one month of a plan — planned and actual expenses and inflows, every *Wydatki* and
 * *Przychody* line with its planned net, actual and difference, Drobne with its members' actuals,
 * the „jednorazowe” rows, „Nieplanowane” and the uncategorised count. Item progress and statuses are
 * B5b's; which rows a month holds is B5b's loader's.
 *
 * Built on `pieces.ts` (counted pieces over `net.ts` and `split.ts`); no netting rule of its own
 * (§9).
 *
 * Signs. Every money figure here is an integer in its **side's own orientation**, the one §4.1
 * writes a net in: on the *Wydatki* side positive is money out, on the *Przychody* side positive is
 * money in. Each figure carries its side (or is named for it: `plannedExpensesMinor`), and the
 * screen draws the sign (§4.8 last bullet: expenses with a minus, inflows with a plus). A net goes
 * below zero only when the other direction outweighs it. A piece in „Nieplanowane” is its row:
 * unsigned amount plus direction, as every transaction in `_shared`.
 *
 * Dependency-free with no I/O (AGENTS.md, "Domain logic goes in supabase/functions/_shared/").
 * Integer grosze throughout; no clock — the month is an input.
 */

import type { MixedCurrencies } from "../month/net.ts";
import type { ListRow } from "../transactions/filter.ts";
import {
  countedPieces,
  exactSum,
  mixedCurrenciesOf,
  netOn,
  type Piece,
} from "./pieces.ts";
import { itemRefundsIn } from "./refund-year.ts";
import type {
  CountedSide,
  Flag,
  LineMonth,
  Pin,
  Plan,
  PlanLine,
  Side,
} from "./types.ts";

/** The key of the „Drobne wydatki” line; every other line's key is its category id (a uuid). */
export const DROBNE_LINE_KEY = "drobne";

/** What the month view reads. */
export interface MonthViewInput {
  /** The current plan of the month's year. */
  plan: Plan;
  /** The month, 1–12 of `plan.year`. */
  month: number;
  /** As `PieceInput.rows`: the loader's rows, taken as given. */
  rows: readonly ListRow[];
  /** As `PieceInput.pins`. */
  pins: readonly Pin[];
  /** As `PieceInput.flags`. */
  flags: readonly Flag[];
}

/** One member of the expanded Drobne (AC22, AC53). */
export interface DrobneMemberView {
  categoryId: string;
  /** Retired, and kept in Drobne: membership changes only on a member's action (§4.4, AC25). */
  retired: boolean;
  /** Its base net minus its flagged one-off pieces (AC16, §4.4): pieces it has in a month its line
   * plans 0 stay in it, though „Nieplanowane” lists them too (AC51a). *Wydatki* orientation. */
  actualMinor: number;
}

/** One line of the month. */
export interface LineView {
  /** The category id, or `DROBNE_LINE_KEY`. */
  key: string;
  kind: "category" | "drobne";
  /** `null` for Drobne. */
  categoryId: string | null;
  /** Drobne is always *Wydatki* (§4.4). */
  side: CountedSide;
  /** A retired category's line kept to the year's end (§4.4, AC27). Always `false` for Drobne. */
  retired: boolean;
  /** amount(m), as stored. */
  amountMinor: number;
  /** refund(m), as stored (resolved, §11); 0 on a line that is not *refundowana*. */
  refundMinor: number;
  /** Planned net(m) = amount(m) − refund(m) (§4.4, AC21). */
  plannedMinor: number;
  /** AC16, §4.4: the base net of its categories in m minus its flagged one-off pieces. Unpinned
   * DBIT pieces in a month whose amount(m) is 0 stay in it (AC51a), though „Nieplanowane” lists
   * them too. For Drobne the sum of its members' actuals (AC22). */
  actualMinor: number;
  /** `actualMinor − plannedMinor`, in the side's orientation: above zero, more went out (*Wydatki*)
   * or came in (*Przychody*) than planned. */
  differenceMinor: number;
  /** Drobne's members, in `Plan.drobneMembers` order; `null` for a category line. */
  members: DrobneMemberView[] | null;
}

/** A category's „jednorazowe” row (§4.6, AC40): its flagged pieces, outside its line's actual. */
export interface OneOffView {
  categoryId: string;
  side: CountedSide;
  /** The line it is shown under: its own, `DROBNE_LINE_KEY` for a Drobne member, `null` for a
   * retired category without a line. */
  lineKey: string | null;
  /** 4.1's net of the flagged pieces, in the side's orientation. */
  netMinor: number;
  /** The flagged pieces, in row order. */
  pieces: Piece[];
}

/** Why a piece is in „Nieplanowane” (§4.8). When more than one applies, the first in this order. */
export type OutsidePlanReason =
  /** A flagged *Wydatki* piece (§4.6). */
  | "jednorazowy"
  /** A piece of a retired category without a line (§4.4). */
  | "kategoria_wycofana"
  /** An unpinned DBIT piece of a *Wydatki* line whose amount(m) is 0. */
  | "linia_bez_kwoty";

export interface OutsidePlanEntry {
  piece: Piece;
  reason: OutsidePlanReason;
}

/** The month's money figures. It has no `kind`: `MixedCurrencies`, the other member of
 * `BudgetMonthView.figures`, is told apart by having one. */
export interface MonthFigures {
  kind?: undefined;
  /** §4.8: Σ *Wydatki* lines' planned net(m) + Σ kept *wydatek* items' payments in m − the refunds
   * falling in m of kept *wydatek* items of this plan and of the previous year's plan
   * (`Plan.previousPlanItems`, AC30a). */
  plannedExpensesMinor: number;
  /** §4.8: Σ *Przychody* lines' planned net(m) + Σ kept *wpływ* items' payments in m. */
  plannedInflowsMinor: number;
  /** §4.8: the net (*Wydatki*) of every counted piece in m that is unpinned on the *Wydatki* side,
   * or pinned to a *wydatek* item whatever its category's side. */
  actualExpensesMinor: number;
  /** §4.8: the same for *Przychody* and *wpływ*, *Przychody* orientation. */
  actualInflowsMinor: number;
  /** The *Wydatki* lines, Drobne among them, in `Plan.lines` order. */
  expenseLines: LineView[];
  /** The *Przychody* lines, in `Plan.lines` order. */
  inflowLines: LineView[];
  /** One row per category with a flagged piece in m, in order of first appearance. */
  oneOffs: OneOffView[];
  /** „Nieplanowane” (§4.8, AC51), each piece once, in row order. */
  outsidePlan: OutsidePlanEntry[];
}

export interface BudgetMonthView {
  year: number;
  month: number;
  /** Counted pieces in m with no category (AC52). A count, not a figure: given also when the
   * figures are `mixed-currencies`, as Miesiąc gives its own uncategorised count then. */
  uncategorisedCount: number;
  /** `mixed-currencies` when the month's counted pieces are not all in PLN (§8: as Miesiąc, no
   * figures for m — none of the above, planned ones included). */
  figures: MonthFigures | MixedCurrencies;
}

/** Where a category's pieces go on the month screen. */
type Placement =
  | { kind: "none" } // poza planem: no line (AC12), in no total
  | { kind: "line"; line: PlanLine; side: CountedSide; retired: boolean }
  | { kind: "drobne" }
  | { kind: "retired-without-line"; side: CountedSide };

function checkMonths(line: PlanLine): void {
  if (line.months.length !== 12) {
    throw new Error(`budget: a line has 12 months, got ${line.months.length}`);
  }
  for (const month of line.months) {
    for (const value of [month.amountMinor, month.refundMinor]) {
      // Zero or negative is valid: a prefilled net can be below zero (B1's
      // `budget_line_months_amount_check`, -999999999999999..999999999999999).
      if (!Number.isSafeInteger(value)) {
        throw new Error(`budget: a line amount is an integer of grosze, got ${value}`);
      }
    }
  }
}

function checkAmount(value: number): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`budget: an item amount is a positive integer of grosze, got ${value}`);
  }
}

/** The plan's structure, checked once: lines by category, Drobne, membership, retirement. */
interface PlanIndex {
  /** The Drobne line, or `null` when the plan has none. */
  drobneLine: PlanLine | null;
  /** The members that count as members — those on the *Wydatki* side — in `Plan.drobneMembers`
   * order. */
  members: string[];
  isRetired(categoryId: string): boolean;
  /** §4.4 and AC12, AC27, AC28. */
  placementOf(categoryId: string): Placement;
}

function indexPlan(plan: Plan): PlanIndex {
  const active = new Map<string, boolean>();
  for (const category of plan.categories) active.set(category.id, category.active);
  const categoryLines = new Map<string, PlanLine>();
  let drobneLine: PlanLine | null = null;
  for (const line of plan.lines) {
    checkMonths(line);
    if (line.kind === "drobne") {
      if (drobneLine !== null) throw new Error("budget: a plan has more than one Drobne line");
      drobneLine = line;
    } else {
      if (line.categoryId === null) throw new Error("budget: a category line has no category");
      if (categoryLines.has(line.categoryId)) {
        throw new Error(`budget: category ${line.categoryId} has two lines`);
      }
      categoryLines.set(line.categoryId, line);
    }
  }

  const sideOf = (categoryId: string): Side => {
    const side = plan.sides.get(categoryId);
    if (side === undefined) throw new Error(`budget: category ${categoryId} has no side in the plan`);
    return side;
  };
  const isRetired = (categoryId: string): boolean => {
    const found = active.get(categoryId);
    if (found === undefined) throw new Error(`budget: category ${categoryId} is unknown`);
    return !found;
  };

  const members = plan.drobneMembers.filter((id) => sideOf(id) === "wydatki");
  const memberSet = new Set(members);
  if (memberSet.size !== members.length) {
    throw new Error("budget: a category is named twice among Drobne's members");
  }
  if (members.length > 0 && drobneLine === null) {
    throw new Error("budget: the plan has Drobne members but no Drobne line");
  }
  for (const id of members) {
    if (categoryLines.has(id)) {
      throw new Error(`budget: category ${id} is a Drobne member and has its own line`);
    }
  }

  const placementOf = (categoryId: string): Placement => {
    const side = sideOf(categoryId);
    if (side === "poza_planem") return { kind: "none" };
    if (memberSet.has(categoryId)) return { kind: "drobne" };
    const retired = isRetired(categoryId);
    const line = categoryLines.get(categoryId);
    if (retired) {
      // AC27: kept while its current-plan line has any non-zero amount; AC28: otherwise gone.
      const kept = line !== undefined && line.months.some((month) => month.amountMinor !== 0);
      return kept
        ? { kind: "line", line, side, retired: true }
        : { kind: "retired-without-line", side };
    }
    if (line === undefined) {
      throw new Error(`budget: category ${categoryId} is on the ${side} side but has no line`);
    }
    return { kind: "line", line, side, retired: false };
  };

  return { drobneLine, members, isRetired, placementOf };
}

function monthOf(line: PlanLine, month: number): LineMonth {
  const found = line.months[month - 1];
  // `checkMonths` has refused a line without 12 months; `monthKeyOf` a month outside 1–12.
  if (found === undefined) throw new Error(`budget: a line has no month ${month}`);
  return found;
}

/** The *Wydatki* line a category's pieces fall on, with amount(m), or `null` for none. */
function expenseLineAmount(
  placement: Placement,
  index: PlanIndex,
  month: number,
): number | null {
  if (placement.kind === "drobne") return monthOf(index.drobneLine as PlanLine, month).amountMinor;
  if (placement.kind === "line" && placement.side === "wydatki") {
    return monthOf(placement.line, month).amountMinor;
  }
  return null;
}

/** The figures of month `input.month` of `input.plan`. */
export function budgetMonthView(input: MonthViewInput): BudgetMonthView {
  const { plan, month } = input;
  const index = indexPlan(plan);
  const pieces = countedPieces(
    { rows: input.rows, pins: input.pins, flags: input.flags, sides: plan.sides },
    plan.year,
    month,
  );
  const uncategorisedCount = pieces.filter((piece) => piece.row.categoryId === null).length;
  const view = { year: plan.year, month, uncategorisedCount };

  const mixed = mixedCurrenciesOf(pieces);
  if (mixed !== null) return { ...view, figures: mixed };

  const placements = new Map<string, Placement>();
  const placementOf = (categoryId: string): Placement => {
    let placement = placements.get(categoryId);
    if (placement === undefined) {
      placement = index.placementOf(categoryId);
      placements.set(categoryId, placement);
    }
    return placement;
  };

  // ---- „Nieplanowane” (§4.8, AC51) ----
  const outsidePlan: OutsidePlanEntry[] = [];
  for (const piece of pieces) {
    const categoryId = piece.row.categoryId;
    if (categoryId === null) continue;
    const placement = placementOf(categoryId);
    let reason: OutsidePlanReason | null = null;
    if (piece.flagged && piece.side === "wydatki") reason = "jednorazowy";
    else if (placement.kind === "retired-without-line") reason = "kategoria_wycofana";
    else if (
      piece.pin === null &&
      !piece.flagged &&
      piece.row.direction === "DBIT" &&
      expenseLineAmount(placement, index, month) === 0
    ) {
      reason = "linia_bez_kwoty";
    }
    if (reason !== null) outsidePlan.push({ piece, reason });
  }

  // ---- each category's actual (AC16) and „jednorazowe” row (§4.6) ----
  const linePieces = new Map<string, Piece[]>();
  const oneOffs = new Map<string, OneOffView>();
  for (const piece of pieces) {
    const categoryId = piece.row.categoryId;
    if (categoryId === null || piece.side === null || piece.side === "poza_planem") continue;
    const placement = placementOf(categoryId);
    if (placement.kind === "none") continue;
    if (piece.flagged) {
      const row = oneOffs.get(categoryId) ?? {
        categoryId,
        side: piece.side,
        lineKey:
          placement.kind === "drobne"
            ? DROBNE_LINE_KEY
            : placement.kind === "line"
              ? categoryId
              : null,
        netMinor: 0,
        pieces: [],
      };
      row.pieces.push(piece);
      oneOffs.set(categoryId, row);
      continue;
    }
    // A piece listed in „Nieplanowane” because its line plans 0 in m stays in the line's actual
    // (§4.4, AC51a); the month's actual expenses are summed from `pieces` below, so each still
    // counts once (AC50). A flagged piece left above; a retired category without a line has no
    // line to count in. A piece taking a planned line over its plan is never listed (§4.8).
    if (piece.pin !== null) continue;
    const list = linePieces.get(categoryId) ?? [];
    list.push(piece);
    linePieces.set(categoryId, list);
  }
  for (const row of oneOffs.values()) row.netMinor = netOn(row.side, row.pieces);
  const actualOf = (categoryId: string, side: CountedSide): number =>
    netOn(side, linePieces.get(categoryId) ?? []);

  // ---- lines ----
  const expenseLines: LineView[] = [];
  const inflowLines: LineView[] = [];
  for (const line of plan.lines) {
    const { amountMinor, refundMinor } = monthOf(line, month);
    const plannedMinor = amountMinor - refundMinor;
    if (line.kind === "drobne") {
      const members = index.members.map((categoryId) => ({
        categoryId,
        retired: index.isRetired(categoryId),
        actualMinor: actualOf(categoryId, "wydatki"),
      }));
      const actualMinor = exactSum(members.map((member) => member.actualMinor));
      expenseLines.push({
        key: DROBNE_LINE_KEY,
        kind: "drobne",
        categoryId: null,
        side: "wydatki",
        retired: false,
        amountMinor,
        refundMinor,
        plannedMinor,
        actualMinor,
        differenceMinor: actualMinor - plannedMinor,
        members,
      });
      continue;
    }
    const categoryId = line.categoryId as string;
    const placement = placementOf(categoryId);
    if (placement.kind !== "line") continue; // poza planem (AC12) or retired without a line (AC28)
    const actualMinor = actualOf(categoryId, placement.side);
    (placement.side === "wydatki" ? expenseLines : inflowLines).push({
      key: categoryId,
      kind: "category",
      categoryId,
      side: placement.side,
      retired: placement.retired,
      amountMinor,
      refundMinor,
      plannedMinor,
      actualMinor,
      differenceMinor: actualMinor - plannedMinor,
      members: null,
    });
  }

  // ---- planned (§4.8; suggestions count nowhere, AC8) ----
  const plannedExpenses: number[] = expenseLines.map((line) => line.plannedMinor);
  const plannedInflows: number[] = inflowLines.map((line) => line.plannedMinor);
  for (const item of plan.items) {
    if (item.suggestion) continue;
    for (const payment of item.payments) {
      checkAmount(payment.amountMinor);
      if (payment.month !== month) continue;
      if (item.kind === "wydatek") plannedExpenses.push(payment.amountMinor);
      else plannedInflows.push(payment.amountMinor);
    }
    for (const refund of item.refunds) checkAmount(refund.amountMinor);
  }
  // Refunds of this plan's *wydatek* items falling in m, and of the previous year's falling in m
  // (AC30a): one rule, `refund-year.ts`; a refund of this plan's item in the next year counts in
  // no figure here.
  const previousItems = plan.previousPlanItems ?? [];
  for (const item of previousItems) {
    if (item.suggestion) continue;
    for (const refund of item.refunds) checkAmount(refund.amountMinor);
  }
  for (const amount of itemRefundsIn(plan.year, month, plan.items, previousItems)) {
    plannedExpenses.push(-amount);
  }
  const plannedExpensesMinor = exactSum(plannedExpenses);
  const plannedInflowsMinor = exactSum(plannedInflows);

  // ---- actual (§4.8, AC50: every counted Wydatki or Przychody piece exactly once) ----
  const expensePieces: Piece[] = [];
  const inflowPieces: Piece[] = [];
  for (const piece of pieces) {
    const side: CountedSide | null =
      piece.pin !== null
        ? piece.pin.itemKind === "wydatek"
          ? "wydatki"
          : "przychody"
        : piece.side === "wydatki" || piece.side === "przychody"
          ? piece.side
          : null;
    if (side === "wydatki") expensePieces.push(piece);
    else if (side === "przychody") inflowPieces.push(piece);
  }

  return {
    ...view,
    figures: {
      plannedExpensesMinor,
      plannedInflowsMinor,
      actualExpensesMinor: netOn("wydatki", expensePieces),
      actualInflowsMinor: netOn("przychody", inflowPieces),
      expenseLines,
      inflowLines,
      oneOffs: [...oneOffs.values()],
      outsidePlan,
    },
  };
}
