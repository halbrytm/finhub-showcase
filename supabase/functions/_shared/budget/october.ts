/**
 * The 2026 import's „October only” mode (.ai/specs/2026-10-19-budget-2027.md §7, amended
 * 2026-10-28; brief .ai/review/budget-b6-october.impl.md; board #131). The import ran on
 * 2026-10-26, so October holds its base net to that date; once October has ended this mode sets
 * every line's October amount to its base net in the whole of October and changes nothing else.
 *
 * The rules, whole:
 *   - **Refusals** (`octoberOnlyRefusal`): before 1 November of the plan's year in Europe/Warsaw
 *     (October is not closed until then; the clock is an input), with no plan for the year, and on
 *     a plan that is not a draft (an approved plan's baseline is frozen; §7: refuses on approved).
 *   - **Which amount** (`octoberOnly`): a category line's October = its category's base net in
 *     October (§4.1), from `baseNetsOfYear` — the computation the import's step 4 uses
 *     (`scripts/budget-import-2026/plan.ts` `planLines`), over the stored sides, pins and flags.
 *     The Drobne line's October = Σ of its members' October base net (§7 step 6, Drobne(m) =
 *     Σ members(m)). Every line, hand-edited October cells included; the written October carries
 *     `edited = false`, the flag a computed amount carries in the import (whose inserts leave the
 *     column's default, B1: `edited boolean not null default false`).
 *   - **What follows** (AC17–AC19, and year Y+1's first n months): exactly what the planning
 *     grid's line save computes after a change of amounts (`src/lib/budget/edit.ts`
 *     `performSaveLineMonths` → `budget_save_line`): on a refunded line every refund that is not
 *     hand-edited is recomputed by `refundRows`, reaching back to Y−1's amounts (AC18); on Y+1's
 *     refunded line of the same category, months 1..its delay that are not hand-edited are
 *     recomputed by `nextYearRefundRows` from Y's new amounts. No second copy of the formula.
 *   - **Nothing else**: the result is a list of cells (`OctoberCell`) — the stored line months
 *     whose value changes — and `octoberOnly` refuses its own result if any cell differs from the
 *     stored month in anything but October's amount and `edited`, or a refund that is not
 *     hand-edited. November–December amounts, other months' amounts, every `edited` and
 *     `refund_edited` flag outside October, items, payments, item refunds, pins, flags, sides and
 *     Drobne membership are not in the result at all.
 *   - A stored line of a category now *poza planem* is not a line (§4.4: each *Wydatki* or
 *     *Przychody* category is a line; AC12) and has no base net (`pieces.ts` `BaseNet`): it is
 *     left as stored, so turning the side back restores its amounts (20261024140000 §4), and
 *     reported as skipped.
 *   - **The preview is the basis** (`octoberWritePlan`, round-2 brief point 3): the canonical text
 *     of exactly the cells a run would write — each with the stored month it was computed from and
 *     its new values, in one stable order. The script prints a hash of it on the dry run and
 *     `--apply` must name that hash; a different plan at apply time refuses the run.
 *   - **The money bound** (`octoberMoneyRefusal`, round-2 brief point 4): the script runs as
 *     `postgres`, so the database's I12 (`check_budget_plan_total`, 20261027130000 §6) does not
 *     fire for it. The plans whose figures the cells change (`octoberBoundYears`: Y, and Y+1 when
 *     a cell is Y+1's) are refused when, with the cells applied, I12's total — Σ|amount| +
 *     Σ|refund| over the line months, Σ the items' payments and refunds, Σ the previous plan's
 *     refunds falling in this year — is past `Number.MAX_SAFE_INTEGER` grosze by `exactSum`, or
 *     when `planGrid`, what the planning screen reads, throws.
 *
 * Dependency-free with no I/O (AGENTS.md, "Domain logic goes in supabase/functions/_shared/").
 * Integer grosze throughout; there is no clock — `now` is an input.
 */

import { warsawDate } from "../calendar.ts";
import { isMixedCurrencies } from "../month/net.ts";
import { planGrid } from "./grid.ts";
import { baseNetsOfYear, exactSum } from "./pieces.ts";
import { refundYearOffset } from "./refund-year.ts";
import { nextYearRefundRows, refundRows } from "./refund.ts";
import type { CountedSide, LineMonth, LineRefund, PieceInput, Plan, PlanItem, PlanLineMonth } from "./types.ts";

/** October, as a plan month (1 = January). */
export const OCTOBER = 10;

/** October of `year` has ended in Europe/Warsaw: `now` is on or after `year`-11-01 there. */
export function octoberClosed(year: number, now: Date): boolean {
  if (!Number.isInteger(year) || year < 1000 || year > 9999) {
    throw new Error(`budget: a year is a four-digit integer, got ${year}`);
  }
  // `YYYY-MM-DD` strings compare as dates (calendar.ts).
  return warsawDate(now) >= `${year}-11-01`;
}

/** Why the mode refuses to run, first match: October still open, no plan, a plan not a draft. */
export type OctoberRefusal = "october-open" | "no-plan" | "not-draft";

/**
 * The mode's refusals. `plan` is the stored plan of `year` (`budget_plans.status`, B1:
 * 'draft' | 'approved'), or `null` when there is none. Anything but 'draft' refuses.
 */
export function octoberOnlyRefusal(input: {
  year: number;
  now: Date;
  plan: { status: string } | null;
}): OctoberRefusal | null {
  if (!octoberClosed(input.year, input.now)) return "october-open";
  if (input.plan === null) return "no-plan";
  if (input.plan.status !== "draft") return "not-draft";
  return null;
}

/** A line of year Y+1 as the mode reads it: what `nextYearRefundRows` needs. */
export interface OctoberNextLine {
  /** `budget_lines.id` of Y+1's line of the same category. */
  lineId: string;
  /** Its p and n, or `null` when it is not refunded (then nothing of it follows). */
  refund: LineRefund | null;
  /** Its 12 months, January first. */
  months: readonly PlanLineMonth[];
}

/** One stored line of year Y's plan. */
export interface OctoberLine {
  /** `budget_lines.id`. */
  lineId: string;
  /** `budget_lines.kind`. */
  kind: "category" | "drobne";
  /** The line's category; `null` for the Drobne line. */
  categoryId: string | null;
  /** p and n when `budget_lines.refunded`, else `null`. */
  refund: LineRefund | null;
  /** Its 12 months as stored, January first. */
  months: readonly PlanLineMonth[];
  /** Y−1's line of the same category, its 12 amounts; `null` when that plan or line does not exist
   * (AC18: then 0), and always for the Drobne line. */
  previousAmounts: readonly number[] | null;
  /** Y+1's line of the same category, or `null` (no such plan or line; always for Drobne). */
  next: OctoberNextLine | null;
}

/** What the mode computes from. */
export interface OctoberInput {
  /** The plan's year, Y. */
  year: number;
  /** Y's transactions with every pin and flag, and `sides` = the stored sides of Y's plan. */
  pieces: PieceInput;
  /** Every stored line of Y's plan, in the order the caller wants them reported. */
  lines: readonly OctoberLine[];
  /** `budget_drobne_members` of Y's plan. */
  drobneMembers: readonly string[];
}

/** One stored line month to write: its new amount, `edited` and refund (`refund_edited` is never
 * written), and the stored month it was computed from, so the writer can refuse a month that
 * changed meanwhile. */
export interface OctoberCell {
  lineId: string;
  /** The plan year the line belongs to: Y, or Y+1 for a following refund. */
  year: number;
  month: number;
  amountMinor: number;
  edited: boolean;
  refundMinor: number;
  /** The month as read. */
  before: PlanLineMonth;
}

/** A refund month that follows, old → new. */
export interface RefundChange {
  month: number;
  oldMinor: number;
  newMinor: number;
}

/** One line's outcome. */
export interface OctoberLineResult {
  lineId: string;
  kind: "category" | "drobne";
  categoryId: string | null;
  /** The line's side: the category's, or *Wydatki* for Drobne (§4.4). */
  side: CountedSide;
  /** October's stored amount and the new one (its base net). */
  oldMinor: number;
  newMinor: number;
  /** October was hand-edited before the run (it is overwritten). */
  wasEdited: boolean;
  /** Y's refunds that follow (not hand-edited, value changes). */
  refunds: RefundChange[];
  /** Y+1's refunds that follow, with that line's id; `null` when none can (no refunded Y+1 line). */
  next: { lineId: string; refunds: RefundChange[] } | null;
}

export interface OctoberTotals {
  oldMinor: number;
  newMinor: number;
}

export type OctoberResult =
  | {
      ok: true;
      /** Every line of Y's plan on a counted side, in the input's order. */
      lines: OctoberLineResult[];
      /** Line ids of stored lines whose category is *poza planem* (left as stored). */
      skippedOutside: string[];
      /** October's amounts summed per side, before and after (Drobne on *Wydatki*). */
      totals: Record<CountedSide, OctoberTotals>;
      /** Exactly the stored line months that change, and nothing else. */
      cells: OctoberCell[];
    }
  /** October's counted pieces are not all PLN: the budget has no figures for it (§3, §8). */
  | { ok: false; reason: "mixed-currencies" };

function checkMonths(months: readonly unknown[], what: string): void {
  if (months.length !== 12) throw new Error(`budget: ${what} has 12 months, got ${months.length}`);
}

const sameMonth = (a: PlanLineMonth, b: PlanLineMonth): boolean =>
  a.amountMinor === b.amountMinor && a.edited === b.edited &&
  a.refundMinor === b.refundMinor && a.refundEdited === b.refundEdited;

/**
 * The guard that makes „changes nothing else” hold by construction: a changed month may differ
 * from the stored one only in October's amount and `edited` (Y only) and in a refund that is not
 * hand-edited. Anything else is a defect here, refused before anything is written.
 */
function checkOnlyAllowed(stored: PlanLineMonth, next: PlanLineMonth, month: number, ownYear: boolean): void {
  if (stored.refundEdited !== next.refundEdited) throw new Error("budget: october-only changed a refund_edited flag");
  if (stored.refundEdited && stored.refundMinor !== next.refundMinor) {
    throw new Error("budget: october-only changed a hand-edited refund");
  }
  const october = ownYear && month === OCTOBER;
  if (!october && (stored.amountMinor !== next.amountMinor || stored.edited !== next.edited)) {
    throw new Error("budget: october-only changed an amount outside October");
  }
}

function changesOf(
  lineId: string, year: number, stored: readonly PlanLineMonth[], after: readonly PlanLineMonth[], ownYear: boolean,
): { cells: OctoberCell[]; refunds: RefundChange[] } {
  const cells: OctoberCell[] = [];
  const refunds: RefundChange[] = [];
  after.forEach((month, index) => {
    const before = stored[index] as PlanLineMonth;
    if (sameMonth(before, month)) return;
    checkOnlyAllowed(before, month, index + 1, ownYear);
    cells.push({
      lineId, year, month: index + 1,
      amountMinor: month.amountMinor, edited: month.edited, refundMinor: month.refundMinor,
      before: { ...before },
    });
    if (before.refundMinor !== month.refundMinor) {
      refunds.push({ month: index + 1, oldMinor: before.refundMinor, newMinor: month.refundMinor });
    }
  });
  return { cells, refunds };
}

/**
 * Sets every line's October to its base net in October and lets the refunds that depend on it
 * follow (file header). Throws on a stored state the plan's invariants forbid (a category with
 * no side, a Drobne member not on *Wydatki*, a line without 12 months).
 */
export function octoberOnly(input: OctoberInput): OctoberResult {
  const october = baseNetsOfYear(input.pieces, input.year)[OCTOBER - 1];
  if (october === undefined || isMixedCurrencies(october)) return { ok: false, reason: "mixed-currencies" };
  const netOf = (categoryId: string): number => october.get(categoryId)?.netMinor ?? 0;
  const sideOf = (categoryId: string) => {
    const side = input.pieces.sides.get(categoryId);
    if (side === undefined) throw new Error(`budget: category ${categoryId} has no side in the plan`);
    return side;
  };

  const lines: OctoberLineResult[] = [];
  const skippedOutside: string[] = [];
  const cells: OctoberCell[] = [];
  const totals: Record<CountedSide, { old: number[]; new: number[] }> = {
    wydatki: { old: [], new: [] },
    przychody: { old: [], new: [] },
  };

  for (const line of input.lines) {
    checkMonths(line.months, "a line");
    let side: CountedSide;
    let amount: number;
    if (line.kind === "drobne") {
      side = "wydatki";
      amount = exactSum(input.drobneMembers.map((categoryId) => {
        if (sideOf(categoryId) !== "wydatki") {
          throw new Error(`budget: Drobne member ${categoryId} is not on the Wydatki side`);
        }
        return netOf(categoryId);
      }));
    } else {
      if (line.categoryId === null) throw new Error("budget: a category line has no category");
      const found = sideOf(line.categoryId);
      if (found === "poza_planem") {
        skippedOutside.push(line.lineId);
        continue;
      }
      side = found;
      amount = netOf(line.categoryId);
    }

    const stored = line.months[OCTOBER - 1] as PlanLineMonth;
    // performSaveLineMonths' order: set the month, then the refunds that are not hand-edited.
    let months: PlanLineMonth[] = line.months.map((month, index) =>
      index === OCTOBER - 1 ? { ...month, amountMinor: amount, edited: false } : { ...month });
    if (line.refund !== null) {
      months = refundRows({ refund: line.refund, months, previousAmounts: line.previousAmounts });
    }
    const own = changesOf(line.lineId, input.year, line.months, months, true);
    cells.push(...own.cells);

    let next: OctoberLineResult["next"] = null;
    if (line.next !== null && line.next.refund !== null) {
      checkMonths(line.next.months, "the next year's line");
      const followed = nextYearRefundRows({
        refund: line.next.refund,
        months: line.next.months,
        previousAmounts: months.map((month) => month.amountMinor),
      });
      const after = changesOf(line.next.lineId, input.year + 1, line.next.months, followed, false);
      cells.push(...after.cells);
      next = { lineId: line.next.lineId, refunds: after.refunds };
    }

    totals[side].old.push(stored.amountMinor);
    totals[side].new.push(amount);
    lines.push({
      lineId: line.lineId, kind: line.kind, categoryId: line.categoryId, side,
      oldMinor: stored.amountMinor, newMinor: amount, wasEdited: stored.edited,
      refunds: own.refunds, next,
    });
  }

  return {
    ok: true,
    lines,
    skippedOutside,
    totals: {
      wydatki: { oldMinor: exactSum(totals.wydatki.old), newMinor: exactSum(totals.wydatki.new) },
      przychody: { oldMinor: exactSum(totals.przychody.old), newMinor: exactSum(totals.przychody.new) },
    },
    cells,
  };
}

// ---- The preview as the basis (round-2 brief point 3) ----

/** A version tag at the head of `octoberWritePlan`'s text: a change of its layout changes every
 * fingerprint, so a preview from an older script can never match. */
const WRITE_PLAN_VERSION = "b6-october-write-plan-v1";

/**
 * The canonical text of exactly what a run writes: every cell, ordered by year, line id and month,
 * each as [year, lineId, month, the stored amount, edited, refund, refund_edited it was computed
 * from, then the new amount, edited and refund]. Equal texts mean the same writes over the same
 * stored months. The script hashes it into the fingerprint `--apply` must name.
 */
export function octoberWritePlan(cells: readonly OctoberCell[]): string {
  const ordered = [...cells].sort((a, b) =>
    a.year - b.year || (a.lineId < b.lineId ? -1 : a.lineId > b.lineId ? 1 : 0) || a.month - b.month);
  return JSON.stringify([WRITE_PLAN_VERSION, ordered.map((c) => [
    c.year, c.lineId, c.month,
    c.before.amountMinor, c.before.edited, c.before.refundMinor, c.before.refundEdited,
    c.amountMinor, c.edited, c.refundMinor,
  ])]);
}

// ---- The money bound (round-2 brief point 4) ----

/** One stored line of a plan as the bound reads it: `PlanLine` with its `budget_lines.id`. */
export interface OctoberBoundLine {
  lineId: string;
  kind: "category" | "drobne";
  categoryId: string | null;
  /** Its 12 months as stored, January first. */
  months: readonly LineMonth[];
}

/** A whole stored plan, as `planGrid` reads it, with its lines' ids so cells can be applied.
 * `items` and `previousPlanItems` are every item, suggestions included (I12 counts them all). */
export interface OctoberBoundPlan extends Omit<Plan, "lines" | "previousPlanItems"> {
  lines: readonly OctoberBoundLine[];
  /** Every item of the plan of `year − 1`; empty when there is none. */
  previousPlanItems: readonly PlanItem[];
}

/** Why the bound refuses: I12's total is past 2^53 − 1 grosze, or `planGrid` throws. */
export interface OctoberMoneyRefusal {
  year: number;
  reason: "total" | "grid";
}

/** The plans whose figures `cells` change, ascending: always `year`, and `year` + 1 when a cell is
 * of that year's plan. A cell of any other year is a defect. */
export function octoberBoundYears(year: number, cells: readonly OctoberCell[]): number[] {
  if (cells.some((c) => c.year !== year && c.year !== year + 1)) {
    throw new Error("budget: october-only wrote a cell outside the plan's year and the next");
  }
  return cells.some((c) => c.year === year + 1) ? [year, year + 1] : [year];
}

/** `plan` with `cells` of its year applied, as `planGrid` reads it. */
function appliedPlan(plan: OctoberBoundPlan, cells: readonly OctoberCell[]): Plan {
  const mine = cells.filter((c) => c.year === plan.year);
  const byCell = new Map(mine.map((c) => [`${c.lineId}:${c.month}`, c]));
  const lineIds = new Set(plan.lines.map((l) => l.lineId));
  if (mine.some((c) => !lineIds.has(c.lineId))) {
    throw new Error(`budget: october-only wrote a cell of a line not in the plan of ${plan.year}`);
  }
  return {
    year: plan.year,
    sides: plan.sides,
    lines: plan.lines.map((line) => {
      checkMonths(line.months, "a line");
      return {
        kind: line.kind,
        categoryId: line.categoryId,
        months: line.months.map((month, index) => {
          const cell = byCell.get(`${line.lineId}:${index + 1}`);
          return cell === undefined
            ? { amountMinor: month.amountMinor, refundMinor: month.refundMinor }
            : { amountMinor: cell.amountMinor, refundMinor: cell.refundMinor };
        }),
      };
    }),
    drobneMembers: plan.drobneMembers,
    items: plan.items,
    previousPlanItems: plan.previousPlanItems,
    categories: plan.categories,
  };
}

/** I12's total of `plan` (20261027130000 §6, `check_budget_plan_total`), summed by `exactSum`,
 * which throws past `Number.MAX_SAFE_INTEGER`. */
function planTotal(plan: Plan, previousPlanItems: readonly PlanItem[]): number {
  const values: number[] = [];
  for (const line of plan.lines) {
    for (const month of line.months) values.push(Math.abs(month.amountMinor), Math.abs(month.refundMinor));
  }
  for (const item of plan.items) {
    for (const payment of item.payments) values.push(payment.amountMinor);
    for (const refund of item.refunds) values.push(refund.amountMinor);
  }
  for (const item of previousPlanItems) {
    for (const refund of item.refunds) if (refundYearOffset(refund) === 1) values.push(refund.amountMinor);
  }
  return exactSum(values);
}

/**
 * The money bound before a write: each of `plans` — the caller passes exactly those of
 * `octoberBoundYears`, as stored — with `cells` applied must keep I12's total within
 * `Number.MAX_SAFE_INTEGER` grosze, and `planGrid` must compute over it without throwing. The
 * first plan that fails, by year, refuses; `null` when none does.
 */
export function octoberMoneyRefusal(
  plans: readonly OctoberBoundPlan[], cells: readonly OctoberCell[],
): OctoberMoneyRefusal | null {
  for (const plan of [...plans].sort((a, b) => a.year - b.year)) {
    const applied = appliedPlan(plan, cells);
    try {
      planTotal(applied, plan.previousPlanItems);
    } catch {
      return { year: plan.year, reason: "total" };
    }
    try {
      planGrid(applied);
    } catch {
      return { year: plan.year, reason: "grid" };
    }
  }
  return null;
}
