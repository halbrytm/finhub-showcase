/**
 * The prefill of a plan for year Y (.ai/specs/2026-10-19-budget-2027.md §4.7; task B4a; AC43,
 * AC44, AC45, AC47, AC48). What B4b writes when a plan is created, and — one line at a time — when
 * a member switches a line's mode or turns *refundowana* on (§4.4, §4.7).
 *
 * THE TWELVE VALUES of a category. From Y−1's **base net** (§4.1, `baseNets`) over Y−1's
 * **complete months** only: month m of Y−1 is complete once it has ended, i.e. when its `YYYY-MM`
 * is before `today`'s month (`today` is an input, the caller's Warsaw date; there is no clock). A
 * month of Y−1 not yet complete takes Y−1's plan amount (`amountMinor`) where Y−1's plan has the
 * category as its own line, else the average of the complete months' values.
 *   - *average*: every month = Σ of the twelve values ÷ 12;
 *   - *jak w zeszłym roku* (`last_year`): each month = its own value.
 * Every amount is then rounded to **10 zł** (1000 grosze): to the nearest, **a tie away from zero**
 * — /cto's reading; the spec says only „round to 10 zł”. The averages are kept exact (a fraction
 * over the number of complete months, in `bigint`) and rounded once, at the end.
 *
 * THE REFUNDED BRANCH (AC45). A line Y−1's plan had *refundowana* inherits *refundowana*, p and n;
 * its amounts come from the same base pieces' **DBIT only** and its refund row from their **CRDT
 * only** (`baseFlows`, the same filter as `baseNets`), averaged or per month as the mode says, and
 * rounded as above. For a month of Y−1 not yet complete the DBIT series takes Y−1's line amount and
 * the CRDT series Y−1's line refund (`refundMinor`), else their averages. Prefilled refund months
 * are not hand-edited (`refundEdited: false`), so the next change to the amounts, p or n recomputes
 * them by the formula (`refund.ts`).
 *
 * ORIENTATION. A line's figures are in its side's orientation (§4.1): Y's side, from
 * `PrefillContext.categories`. Which pieces are base pieces at all is decided by Y−1's sides
 * (`PieceInput.sides`, §11: a piece's side is its category's side in its year's plan); where a
 * category's side in Y−1 is the other counted side than in Y, its net is negated (the same pieces,
 * the other orientation of §4.1).
 *
 * DROBNE. With a Y−1 plan, Y's members are Y−1's members (AC46's data; the copy is B4b's write);
 * with none, every *Wydatki* category whose twelve prefilled amounts total under 300 zł joins it
 * (AC47). Drobne(m) = Σ its members' prefilled amounts(m) — each member prefilled in the Drobne
 * line's mode, rounded, then summed; only members on the *Wydatki* side count, as in `month.ts`.
 *
 * ITEMS (AC48). Every Y−1 item copied one year on with `suggestion: true`: name, kind, category,
 * payments and refunds at the same month numbers, each refund keeping its `yearOffset` (a refund in
 * the year after the item's plan stays in the year after, §4.5 amended 2026-10-27).
 *
 * Mixed currencies. When a complete month of Y−1 has counted pieces not all in PLN, Miesiąc has no
 * figures for it (§3, §8) and neither has the prefill: the result is `mixed-currencies`, naming the
 * months, and no amount is given.
 *
 * Dependency-free with no I/O (AGENTS.md, "Domain logic goes in supabase/functions/_shared/").
 * Integer grosze throughout.
 */

import { isMixedCurrencies } from "../month/net.ts";
import {
  baseFlows,
  baseNets,
  countedPiecesOfYear,
  exactSum,
  monthKeyOf,
  type BaseFlow,
  type BaseNet,
} from "./pieces.ts";
import { checkRefund } from "./refund.ts";
import type {
  CountedSide,
  ItemAmount,
  ItemKind,
  ItemRefund,
  LineMode,
  LineMonth,
  LineRefund,
  PieceInput,
  PlanLineMonth,
  PrefillCategory,
  PreviousPlan,
  PreviousPlanLine,
  Side,
} from "./types.ts";

/** The prefill's rounding step: 10 zł (§4.7). */
export const PREFILL_STEP_MINOR = 1000;

/** AC47: a *Wydatki* category whose prefill totals under this for the year joins Drobne (300 zł). */
export const DROBNE_THRESHOLD_MINOR = 30000;

/** What every prefill reads. */
export interface PrefillContext {
  /** Y, the plan's year. */
  year: number;
  /** `YYYY-MM-DD`, the caller's today (Warsaw). Decides which months of Y−1 are complete. */
  today: string;
  /** Y−1's rows, pins and flags, and the sides they are read with (§11: the sides of Y−1's plan).
   * Rows outside Y−1 are ignored. */
  previousYear: PieceInput;
  /** Y−1's plan, or `null` when there is none. */
  previousPlan: PreviousPlan | null;
  /** Every category with its side in Y's plan — each Drobne member among them — in the order the
   * plan's lines are to be given. Every *Wydatki* or *Przychody* category here that is not a Drobne
   * member gets a line; which categories the list holds is the caller's. */
  categories: readonly PrefillCategory[];
}

/** A prefilled line, as B4b writes it into `budget_lines` and its 12 `budget_line_months`. */
export interface PrefilledLine {
  kind: "category" | "drobne";
  /** `null` for the Drobne line. */
  categoryId: string | null;
  mode: LineMode;
  /** p and n when *refundowana*, else `null`. Never set on Drobne. */
  refund: LineRefund | null;
  /** 12 months, January first; `edited` and `refundEdited` are `false` (nothing is hand-edited
   * yet); `refundMinor` is 0 on a line that is not refunded. */
  months: PlanLineMonth[];
}

/** An item copied from Y−1 (AC48), as B4b writes it into `budget_items` with its payments and
 * refunds. No id: the row is new. */
export interface ItemSuggestion {
  name: string;
  kind: ItemKind;
  categoryId: string;
  /** Same month numbers and amounts as in Y−1, now months of Y. */
  payments: ItemAmount[];
  /** Same month numbers, amounts and `yearOffset` as in Y−1: a refund Y−1's item had in Y is the
   * suggestion's in Y+1 (one year on, §4.7; AC30). */
  refunds: ItemRefund[];
  suggestion: true;
}

/** The prefill of a whole plan. Has no `kind`: `PrefillMixedCurrencies` is told apart by one. */
export interface PlanPrefill {
  kind?: undefined;
  year: number;
  /** One line per *Wydatki* or *Przychody* category of `categories` that is not a Drobne member,
   * in `categories` order, then the Drobne line when the plan has one: when Y−1's plan has a Drobne
   * line, or when at least one category is a member. */
  lines: PrefilledLine[];
  /** Y's Drobne members: Y−1's, in Y−1's order; with no Y−1 plan, the categories under 300 zł in
   * `categories` order. */
  drobneMembers: string[];
  /** Y−1's items as suggestions, in Y−1's order; empty with no Y−1 plan. */
  items: ItemSuggestion[];
}

/** No prefill: these complete months of Y−1 (1–12) hold counted pieces not all in PLN. */
export interface PrefillMixedCurrencies {
  kind: "mixed-currencies";
  months: number[];
}

/** One line to prefill on its own (§4.4, §4.7: a mode switch, or *refundowana* turned on). */
export type LineRequest =
  | {
      kind: "category";
      categoryId: string;
      /** The line's mode after the change. */
      mode: LineMode;
      /** p and n for the refunded branch, or `null` for a line that is not refunded. */
      refund: LineRefund | null;
    }
  | {
      kind: "drobne";
      /** Y's Drobne members as they stand. */
      members: readonly string[];
      /** Drobne's mode after the change. */
      mode: LineMode;
    };

const DAY_PATTERN = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

/** Y−1's figures, read once. */
interface Source {
  year: number;
  /** Index m − 1: month m of Y−1 has ended. */
  complete: boolean[];
  completeCount: number;
  /** Index m − 1: the base nets and flows of a complete month; empty for a month not complete. */
  nets: Map<string, BaseNet>[];
  flows: Map<string, BaseFlow>[];
  /** Y−1's own category lines, by category. */
  previousLines: Map<string, PreviousPlanLine>;
  previousDrobne: PreviousPlanLine | null;
  /** Y's sides. */
  sides: Map<string, Side>;
}

function prepare(context: PrefillContext): Source | PrefillMixedCurrencies {
  const { year, today, previousPlan } = context;
  // `monthKeyOf` refuses a year that is not four digits.
  monthKeyOf(year, 1);
  const previousYear = year - 1;
  if (!DAY_PATTERN.test(today)) throw new Error(`budget: today is a YYYY-MM-DD day, got ${today}`);
  if (previousPlan !== null && previousPlan.year !== previousYear) {
    throw new Error(`budget: the previous plan is of ${previousPlan.year}, not ${previousYear}`);
  }

  const sides = new Map<string, Side>();
  for (const category of context.categories) {
    if (sides.has(category.id)) throw new Error(`budget: category ${category.id} is listed twice`);
    sides.set(category.id, category.side);
  }

  const todayMonth = today.slice(0, 7);
  const complete = Array.from({ length: 12 }, (_, i) => monthKeyOf(previousYear, i + 1) < todayMonth);
  const pieces = countedPiecesOfYear(context.previousYear, previousYear);
  const nets: Map<string, BaseNet>[] = [];
  const flows: Map<string, BaseFlow>[] = [];
  const mixedMonths: number[] = [];
  for (let i = 0; i < 12; i += 1) {
    if (!complete[i]) {
      nets.push(new Map());
      flows.push(new Map());
      continue;
    }
    const monthPieces = pieces[i] ?? [];
    const net = baseNets(monthPieces);
    const flow = baseFlows(monthPieces);
    if (isMixedCurrencies(net) || isMixedCurrencies(flow)) {
      mixedMonths.push(i + 1);
      nets.push(new Map());
      flows.push(new Map());
      continue;
    }
    nets.push(net);
    flows.push(flow);
  }
  if (mixedMonths.length > 0) return { kind: "mixed-currencies", months: mixedMonths };

  const previousLines = new Map<string, PreviousPlanLine>();
  let previousDrobne: PreviousPlanLine | null = null;
  for (const line of previousPlan?.lines ?? []) {
    if (line.months.length !== 12) {
      throw new Error(`budget: a line has 12 months, got ${line.months.length}`);
    }
    if (line.kind === "drobne") {
      if (previousDrobne !== null) throw new Error("budget: a plan has more than one Drobne line");
      previousDrobne = line;
    } else {
      if (line.categoryId === null) throw new Error("budget: a category line has no category");
      if (previousLines.has(line.categoryId)) {
        throw new Error(`budget: category ${line.categoryId} has two lines`);
      }
      previousLines.set(line.categoryId, line);
    }
  }

  return {
    year,
    complete,
    completeCount: complete.filter(Boolean).length,
    nets,
    flows,
    previousLines,
    previousDrobne,
    sides,
  };
}

function sideOf(source: Source, categoryId: string): Side {
  const side = source.sides.get(categoryId);
  if (side === undefined) throw new Error(`budget: category ${categoryId} has no side in the plan`);
  return side;
}

/** Which of Y−1's figures a series reads. */
type SeriesKind = "net" | "debit" | "credit";

/** Twelve values as fractions over one denominator: value(m) = `scaled[m − 1] / denominator`. */
interface Series {
  scaled: bigint[];
  denominator: bigint;
}

function checkSafe(value: number): bigint {
  if (!Number.isSafeInteger(value)) {
    throw new Error(`budget: an amount is a safe integer of grosze, got ${value}`);
  }
  return BigInt(value);
}

/** A complete month's value of one category. */
function completeValue(
  source: Source,
  index: number,
  categoryId: string,
  side: CountedSide,
  kind: SeriesKind,
): bigint {
  if (kind === "net") {
    const base = (source.nets[index] as Map<string, BaseNet>).get(categoryId);
    if (base === undefined) return 0n;
    const net = checkSafe(base.netMinor);
    return base.side === side ? net : -net;
  }
  const flow = (source.flows[index] as Map<string, BaseFlow>).get(categoryId);
  if (flow === undefined) return 0n;
  return checkSafe(kind === "debit" ? flow.debitMinor : flow.creditMinor);
}

function seriesOf(
  source: Source,
  categoryId: string,
  side: CountedSide,
  kind: SeriesKind,
): Series {
  const count = BigInt(source.completeCount);
  // With no complete month, every value must come from Y−1's line; a denominator of 1 keeps them
  // whole.
  const denominator = count > 0n ? count : 1n;
  const completeValues: bigint[] = [];
  for (let i = 0; i < 12; i += 1) {
    if (source.complete[i]) completeValues.push(completeValue(source, i, categoryId, side, kind));
  }
  const completeTotal = completeValues.reduce((total, value) => total + value, 0n);
  const previousLine = source.previousLines.get(categoryId);

  const scaled: bigint[] = [];
  let next = 0;
  for (let i = 0; i < 12; i += 1) {
    if (source.complete[i]) {
      scaled.push((completeValues[next] as bigint) * denominator);
      next += 1;
      continue;
    }
    if (previousLine !== undefined) {
      const month = previousLine.months[i] as LineMonth;
      scaled.push(checkSafe(kind === "credit" ? month.refundMinor : month.amountMinor) * denominator);
      continue;
    }
    if (count === 0n) {
      throw new Error(
        `budget: month ${i + 1} of ${source.year - 1} is not complete, no month of that year is, ` +
          `and that year's plan has no line for category ${categoryId}: there is nothing to average`,
      );
    }
    // The average of the complete months: completeTotal / count = completeTotal × 1 / denominator.
    scaled.push(completeTotal);
  }
  return { scaled, denominator };
}

/** `numerator / denominator` (denominator > 0) to the nearest 10 zł, a tie away from zero. */
export function roundToStep(numerator: bigint, denominator: bigint): number {
  const divisor = denominator * BigInt(PREFILL_STEP_MINOR);
  const negative = numerator < 0n;
  const magnitude = negative ? -numerator : numerator;
  const steps = (2n * magnitude + divisor) / (2n * divisor);
  const rounded = Number(steps * BigInt(PREFILL_STEP_MINOR));
  if (!Number.isSafeInteger(rounded)) {
    throw new Error(`budget: a prefilled amount is outside the safe integer range`);
  }
  // `0 - 0` is `0`; `-rounded` of 0 would be `-0`.
  return negative && rounded !== 0 ? -rounded : rounded;
}

function amountsOf(series: Series, mode: LineMode): number[] {
  if (mode === "last_year") {
    return series.scaled.map((value) => roundToStep(value, series.denominator));
  }
  const total = series.scaled.reduce((sum, value) => sum + value, 0n);
  const average = roundToStep(total, series.denominator * 12n);
  return Array.from({ length: 12 }, () => average);
}

function checkMode(mode: LineMode): void {
  if (mode !== "average" && mode !== "last_year") {
    throw new Error(`budget: a line mode is average or last_year, got ${String(mode)}`);
  }
}

function monthsOf(amounts: readonly number[], refunds: readonly number[] | null): PlanLineMonth[] {
  return amounts.map((amountMinor, i) => ({
    amountMinor,
    refundMinor: refunds === null ? 0 : (refunds[i] as number),
    edited: false,
    refundEdited: false,
  }));
}

function categoryLine(
  source: Source,
  categoryId: string,
  mode: LineMode,
  refund: LineRefund | null,
): PrefilledLine {
  checkMode(mode);
  const side = sideOf(source, categoryId);
  if (side === "poza_planem") {
    throw new Error(`budget: category ${categoryId} is poza planem and has no line`);
  }
  if (refund === null) {
    const amounts = amountsOf(seriesOf(source, categoryId, side, "net"), mode);
    return { kind: "category", categoryId, mode, refund: null, months: monthsOf(amounts, null) };
  }
  checkRefund(refund);
  if (side !== "wydatki") {
    throw new Error(`budget: only a Wydatki line is refunded; category ${categoryId} is ${side}`);
  }
  const amounts = amountsOf(seriesOf(source, categoryId, side, "debit"), mode);
  const refunds = amountsOf(seriesOf(source, categoryId, side, "credit"), mode);
  return {
    kind: "category",
    categoryId,
    mode,
    refund: { percent: refund.percent, delay: refund.delay },
    months: monthsOf(amounts, refunds),
  };
}

function drobneLine(source: Source, members: readonly string[], mode: LineMode): PrefilledLine {
  checkMode(mode);
  if (new Set(members).size !== members.length) {
    throw new Error("budget: a category is named twice among Drobne's members");
  }
  // Only *Wydatki* members count, as in `month.ts`; `sideOf` refuses an unknown category.
  const counted = members.filter((categoryId) => sideOf(source, categoryId) === "wydatki");
  const previous = source.previousDrobne;
  if (previous !== null) {
    // Inherited Drobne is a line of Y−1's plan (§4.4), so §4.7's line rule applies to it as a whole:
    // a complete month of Y−1 is the members' summed base net, a month not yet complete is Y−1's
    // Drobne amount for it — never the members' averages — rounded once (verifier, B4a round 1).
    const scaled = Array.from({ length: 12 }, (_, i) =>
      source.complete[i]
        ? counted.reduce((total, id) => total + completeValue(source, i, id, "wydatki", "net"), 0n)
        : checkSafe((previous.months[i] as LineMonth).amountMinor),
    );
    const amounts = amountsOf({ scaled, denominator: 1n }, mode);
    return { kind: "drobne", categoryId: null, mode, refund: null, months: monthsOf(amounts, null) };
  }
  const perMember: number[][] = [];
  for (const categoryId of counted) {
    perMember.push(amountsOf(seriesOf(source, categoryId, "wydatki", "net"), mode));
  }
  const amounts = Array.from({ length: 12 }, (_, i) =>
    exactSum(perMember.map((memberAmounts) => memberAmounts[i] as number)),
  );
  return { kind: "drobne", categoryId: null, mode, refund: null, months: monthsOf(amounts, null) };
}

/**
 * The prefill of the whole plan for `context.year` (AC43, AC44, AC45, AC47, AC48). Each line's mode
 * and refund settings are its Y−1 line's where Y−1's plan has the line (the refunded branch, AC45),
 * else *average* and not refunded; Drobne's mode is Y−1's Drobne line's, else *average*.
 */
export function prefillPlan(context: PrefillContext): PlanPrefill | PrefillMixedCurrencies {
  const source = prepare(context);
  if ("kind" in source) return source;
  const previousPlan = context.previousPlan;

  const lines: PrefilledLine[] = [];
  let drobneMembers: string[];
  let drobneMode: LineMode = "average";
  let hasDrobne: boolean;
  if (previousPlan !== null) {
    drobneMembers = [...previousPlan.drobneMembers];
    if (source.previousDrobne !== null) drobneMode = source.previousDrobne.mode;
    hasDrobne = source.previousDrobne !== null || drobneMembers.length > 0;
    const memberSet = new Set(drobneMembers);
    for (const category of context.categories) {
      if (category.side === "poza_planem" || memberSet.has(category.id)) continue;
      const previousLine = source.previousLines.get(category.id);
      lines.push(
        categoryLine(
          source,
          category.id,
          previousLine?.mode ?? "average",
          previousLine?.refund ?? null,
        ),
      );
    }
  } else {
    drobneMembers = [];
    for (const category of context.categories) {
      if (category.side === "poza_planem") continue;
      const line = categoryLine(source, category.id, "average", null);
      const total = exactSum(line.months.map((month) => month.amountMinor));
      if (category.side === "wydatki" && total < DROBNE_THRESHOLD_MINOR) {
        drobneMembers.push(category.id);
        continue;
      }
      lines.push(line);
    }
    hasDrobne = drobneMembers.length > 0;
  }
  if (hasDrobne) lines.push(drobneLine(source, drobneMembers, drobneMode));

  const items: ItemSuggestion[] = (previousPlan?.items ?? []).map((item) => ({
    name: item.name,
    kind: item.kind,
    categoryId: item.categoryId,
    payments: item.payments.map(({ month, amountMinor }) => ({ month, amountMinor })),
    refunds: item.refunds.map(({ month, amountMinor, yearOffset }) => ({ month, amountMinor, yearOffset })),
    suggestion: true,
  }));

  return { year: context.year, lines, drobneMembers, items };
}

/**
 * The prefill of one line on its own (§4.4, §4.7): after a mode switch, or with *refundowana*
 * turned on (`request.refund` set: the refunded branch). All 12 months; B4b overwrites the line's
 * months with them after the member confirms the hand-edited months it names.
 */
export function prefillLine(
  context: PrefillContext,
  request: LineRequest,
): PrefilledLine | PrefillMixedCurrencies {
  const source = prepare(context);
  if ("kind" in source) return source;
  return request.kind === "drobne"
    ? drobneLine(source, request.members, request.mode)
    : categoryLine(source, request.categoryId, request.mode, request.refund);
}
