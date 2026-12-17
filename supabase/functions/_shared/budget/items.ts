/**
 * Items: their pinned pieces, progress and statuses, and the month screen's item list
 * (.ai/specs/2026-10-19-budget-2027.md §4.5, §4.8, §8 rows 1, 2 and 4; task B5b, part 1). Which
 * rows, items and pins exist is the loader's (B5b, part 2); they are taken as given.
 *
 * A pinned piece is found by `pieceKey`/`partOf` over `expandSplits`, and one outside totals
 * (`isOutsideTotals`) counts nowhere (§8 row 4): the same definition of a piece and of "counted" as
 * `pieces.ts`, with no second one. A pinned piece counts for its item whatever its category's side
 * (§4.8, spec §13 #9), so no side is read here, and its date may lie in any month of any year (§4.5:
 * a December deposit for next year's holiday).
 *
 * Signs. Progress figures are in the item's own orientation: a *wydatek*'s spent and refunded are
 * unsigned sums of DBIT and of CRDT; a *wpływ*'s received is Σ CRDT − Σ DBIT, below zero only when
 * the DBIT outweighs it. A pinned piece is its row: unsigned amount plus direction.
 *
 * Dependency-free with no I/O (AGENTS.md, "Domain logic goes in supabase/functions/_shared/").
 * Integer grosze, every sum through `exactSum`; no clock — today is an input.
 */

import { isOutsideTotals, signedAmount, type MixedCurrencies } from "../month/net.ts";
import type { ListRow } from "../transactions/filter.ts";
import { expandSplits, type PartRow } from "../transactions/split.ts";
import { exactSum, monthKeyOf, partOf, pieceKey } from "./pieces.ts";
import { hasRefundIn, refundFallsIn, refundYear, refundYearOffset } from "./refund-year.ts";
import {
  PLAN_CURRENCY,
  type ItemAmount,
  type Pin,
  type PiecePart,
  type PlanItem,
} from "./types.ts";

/** An item together with the year of the plan it belongs to: a payment's month is a month of that
 * year, a refund's of that year or the next (§4.5; `refund-year.ts`). */
export interface YearItem {
  /** `budget_plans.year` of the item's plan. */
  planYear: number;
  /** The item as `types.ts` defines it (`budget_items` with its payments and refunds). */
  item: PlanItem;
  /** A member marked it *zrealizowana* by hand (`budget_item_realised`, package 6 AC13): its status
   * is *zrealizowana* whatever its figures, so never *zaległa*. Absent: not marked. Removing the mark
   * returns the computed status (AC14). */
  realisedByHand?: boolean;
}

/** One counted piece pinned to an item, as the item screen lists it (AC39). */
export interface PinnedPiece {
  /** `pieceKey(transactionId, part)`. */
  key: string;
  /** `transactions.id`. */
  transactionId: string;
  /** `null` for an unsplit transaction or a split one's remainder, else the part's category id. */
  part: PiecePart;
  /** The piece as `expandSplit` gives it: its `categoryId` and `amountMinor` are the piece's, its
   * direction, currency, date and the rest are its transaction's. */
  row: PartRow;
}

/** Progress of a *wydatek* item (§4.5). */
export interface ExpenseProgress {
  kind: "wydatek";
  /** Σ DBIT of its counted pinned pieces, grosze, unsigned. */
  spentMinor: number;
  /** Σ CRDT of its counted pinned pieces, grosze, unsigned. Does not lower `spentMinor` (AC36). */
  refundedMinor: number;
  /** Σ of its payments, grosze. */
  plannedMinor: number;
  /** Σ of its planned refunds, grosze; 0 when it has none. All of them, those falling in the year
   * after its plan's included (D-3: the item screen shows the item whole). */
  refundsPlannedMinor: number;
}

/** Progress of a *wpływ* item (§4.5). */
export interface InflowProgress {
  kind: "wplyw";
  /** Σ CRDT − Σ DBIT of its counted pinned pieces, grosze; may be below zero. */
  receivedMinor: number;
  /** Σ of its payments, grosze. */
  plannedMinor: number;
}

export type ItemProgress = ExpenseProgress | InflowProgress;

/** §4.5's status, first match. */
export type ItemStatus = "zrealizowana" | "zalegla" | "w_trakcie" | "planowana";

/** An item as of today: what the item screen and the month screen show of it. */
export interface ItemView {
  /** The item's plan year. */
  planYear: number;
  item: PlanItem;
  /** Its counted pinned pieces, by resolved date, then transaction id, then part (`null` first,
   * then by category id). */
  pieces: PinnedPiece[];
  /** `mixed-currencies` when a counted pinned piece is not in the plan's currency: no figure is
   * drawn over two currencies, as Miesiąc draws none (§3 last bullet, §8). */
  progress: ItemProgress | MixedCurrencies;
  /** §4.5's status as of today; `null` when `progress` is `mixed-currencies`, unless the item is
   * marked realised by hand, which is *zrealizowana* whatever its figures (package 6 AC13). */
  status: ItemStatus | null;
  /** *zwrot zaległy* (§4.5, AC38): refunded < Σ refunds planned in months before today's month,
   * each refund's month taken in the year it falls in (`refundYear`).
   * Always `false` for a *wpływ*, which has no refunds; `null` when `progress` is
   * `mixed-currencies`. */
  refundOverdue: boolean | null;
}

/** One item on the month screen (§4.8, AC55). */
export interface MonthItemView extends ItemView {
  /** It has a payment in the month (of its own plan's year) or, a *wydatek*, a refund falling in
   * the month (`refundFallsIn`: of its own plan's year, or of the next — an item of the previous
   * year's plan, AC30a, §4.10). */
  plannedInMonth: boolean;
  /** It has a counted pinned piece whose resolved date is in the month. */
  pinnedInMonth: boolean;
}

/** What the item functions read. */
export interface ItemInput {
  /** Transactions as `ListRow`, of any dates: the loader's. Splits are expanded here and pieces
   * outside totals dropped. A pin whose piece is not among them counts nowhere. */
  rows: readonly ListRow[];
  /** Pins that may touch these items; pins of items not asked about are ignored. A piece pinned
   * twice is refused as an error (B3a makes it impossible, §4.5). */
  pins: readonly Pin[];
  /** Today, `YYYY-MM-DD`, the caller's Warsaw date (`_shared/calendar.ts` `warsawDate`). */
  today: string;
}

/** The month screen's input: `ItemInput` plus every plan's items and the month shown. */
export interface MonthItemsInput extends ItemInput {
  /** The items of every plan the loader read, each with its plan's year. Suggestions are left out
   * (AC8). */
  items: readonly YearItem[];
  /** The year of the month shown. */
  year: number;
  /** The month shown, 1–12. */
  month: number;
}

interface YearMonth {
  year: number;
  month: number;
}

function parseToday(today: string): YearMonth {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(today);
  if (match === null) throw new Error(`budget: today is YYYY-MM-DD, got ${today}`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  monthKeyOf(year, month);
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day < 1 || day > daysInMonth) throw new Error(`budget: today is not a date, got ${today}`);
  return { year, month };
}

/** (year, month) falls before today's (year, month): an earlier year always, a later never. */
function isBefore(year: number, month: number, today: YearMonth): boolean {
  return year < today.year || (year === today.year && month < today.month);
}

function checkAmounts(amounts: readonly ItemAmount[], what: string, itemId: string): void {
  for (const amount of amounts) {
    if (!Number.isSafeInteger(amount.amountMinor) || amount.amountMinor <= 0) {
      throw new Error(
        `budget: a ${what} of item ${itemId} is a positive integer of grosze, got ${amount.amountMinor}`,
      );
    }
    if (!Number.isInteger(amount.month) || amount.month < 1 || amount.month > 12) {
      throw new Error(`budget: a ${what} month of item ${itemId} is 1–12, got ${amount.month}`);
    }
  }
}

/** Refuses an item in a state the database refuses (AC29, AC30, BU008). */
function checkItem(entry: YearItem): void {
  const { item } = entry;
  monthKeyOf(entry.planYear, 1);
  if (item.payments.length === 0) throw new Error(`budget: item ${item.id} has no payment`);
  checkAmounts(item.payments, "payment", item.id);
  checkAmounts(item.refunds, "refund", item.id);
  // AC30: a refund in the plan's year or the next; refuses any other offset.
  for (const refund of item.refunds) refundYearOffset(refund);
  if (item.kind === "wplyw" && item.refunds.length > 0) {
    throw new Error(`budget: item ${item.id} is a wpływ and has refunds`);
  }
}

/** Every counted piece of the rows, by key. */
function countedByKey(rows: readonly ListRow[]): Map<string, PinnedPiece> {
  const pieces = new Map<string, PinnedPiece>();
  for (const row of expandSplits(rows)) {
    if (isOutsideTotals(row)) continue;
    // Refuses a negative or non-integer amount, as every netting function of `net.ts` does.
    signedAmount(row);
    const part = partOf(row);
    const key = pieceKey(row.id, part);
    if (pieces.has(key)) throw new Error(`budget: piece ${key} is among the rows twice`);
    pieces.set(key, { key, transactionId: row.id, part, row });
  }
  return pieces;
}

function compareText(a: string, b: string): number {
  return a === b ? 0 : a < b ? -1 : 1;
}

function comparePieces(a: PinnedPiece, b: PinnedPiece): number {
  return (
    compareText(a.row.resolvedDate, b.row.resolvedDate) ||
    compareText(a.transactionId, b.transactionId) ||
    (a.part === b.part
      ? 0
      : a.part === null
        ? -1
        : b.part === null
          ? 1
          : compareText(a.part, b.part))
  );
}

/** Each item's counted pinned pieces, sorted; items with none are absent. */
function piecesByItem(
  input: ItemInput,
  items: ReadonlyMap<string, YearItem>,
): Map<string, PinnedPiece[]> {
  const counted = countedByKey(input.rows);
  const seen = new Set<string>();
  const result = new Map<string, PinnedPiece[]>();
  for (const pin of input.pins) {
    const key = pieceKey(pin.transactionId, pin.part);
    if (seen.has(key)) throw new Error(`budget: piece ${key} is pinned twice`);
    seen.add(key);
    const entry = items.get(pin.itemId);
    if (entry === undefined) continue;
    if (entry.item.kind !== pin.itemKind) {
      throw new Error(
        `budget: the pin on ${key} names kind ${pin.itemKind}, item ${pin.itemId} is ${entry.item.kind}`,
      );
    }
    // §8 rows 1, 2 and 4: a pin whose piece is gone or outside totals stays and counts nowhere.
    const piece = counted.get(key);
    if (piece === undefined) continue;
    const list = result.get(pin.itemId) ?? [];
    list.push(piece);
    result.set(pin.itemId, list);
  }
  for (const list of result.values()) list.sort(comparePieces);
  return result;
}

function progressOf(
  item: PlanItem,
  pieces: readonly PinnedPiece[],
): ItemProgress | MixedCurrencies {
  if (pieces.some((piece) => piece.row.currency !== PLAN_CURRENCY)) {
    return { kind: "mixed-currencies" };
  }
  const plannedMinor = exactSum(item.payments.map((payment) => payment.amountMinor));
  if (item.kind === "wplyw") {
    return {
      kind: "wplyw",
      receivedMinor: exactSum(pieces.map((piece) => signedAmount(piece.row))),
      plannedMinor,
    };
  }
  return {
    kind: "wydatek",
    spentMinor: exactSum(
      pieces
        .filter((piece) => piece.row.direction === "DBIT")
        .map((piece) => piece.row.amountMinor),
    ),
    refundedMinor: exactSum(
      pieces
        .filter((piece) => piece.row.direction === "CRDT")
        .map((piece) => piece.row.amountMinor),
    ),
    plannedMinor,
    refundsPlannedMinor: exactSum(item.refunds.map((refund) => refund.amountMinor)),
  };
}

function viewOf(entry: YearItem, pieces: PinnedPiece[], today: YearMonth): ItemView {
  const { item, planYear } = entry;
  const progress = progressOf(item, pieces);
  const byHand = entry.realisedByHand === true;
  if (progress.kind === "mixed-currencies") {
    return { planYear, item, pieces, progress, status: byHand ? "zrealizowana" : null, refundOverdue: null };
  }
  const realisedMinor = progress.kind === "wydatek" ? progress.spentMinor : progress.receivedMinor;
  const dueMinor = exactSum(
    item.payments
      .filter((payment) => isBefore(planYear, payment.month, today))
      .map((payment) => payment.amountMinor),
  );
  const status: ItemStatus =
    byHand || realisedMinor >= progress.plannedMinor
      ? "zrealizowana"
      : realisedMinor < dueMinor
        ? "zalegla"
        : pieces.length > 0
          ? "w_trakcie"
          : "planowana";
  let refundOverdue = false;
  if (progress.kind === "wydatek") {
    const refundsDueMinor = exactSum(
      item.refunds
        .filter((refund) => isBefore(refundYear(planYear, refund), refund.month, today))
        .map((refund) => refund.amountMinor),
    );
    refundOverdue = progress.refundedMinor < refundsDueMinor;
  }
  return { planYear, item, pieces, progress, status, refundOverdue };
}

function indexItems(items: readonly YearItem[]): Map<string, YearItem> {
  const byId = new Map<string, YearItem>();
  for (const entry of items) {
    if (byId.has(entry.item.id)) throw new Error(`budget: item ${entry.item.id} is given twice`);
    checkItem(entry);
    byId.set(entry.item.id, entry);
  }
  return byId;
}

/**
 * One item as of today (§4.5; the item screen, AC36–AC39): its counted pinned pieces, its progress,
 * its status and *zwrot zaległy*. `null` for a suggestion, which is never shown or given a status
 * (AC8).
 */
export function itemView(entry: YearItem, input: ItemInput): ItemView | null {
  const today = parseToday(input.today);
  const items = indexItems([entry]);
  if (entry.item.suggestion) return null;
  return viewOf(entry, piecesByItem(input, items).get(entry.item.id) ?? [], today);
}

/**
 * The items the month screen lists for `month` of `year` (§4.8, AC55), in the order of
 * `input.items`, each with its progress and both statuses as of today: those with a payment or a
 * refund in the month (a refund of an item of the previous year's plan falling in it included,
 * AC30a; with or without a plan for `year`, §4.10 „B2”), those with a counted pinned piece in the
 * month (of any plan's year), and —
 * when the month is today's — every *zaległa* item and every item with *zwrot zaległy*.
 * Suggestions are left out (AC8).
 */
export function monthItems(input: MonthItemsInput): MonthItemView[] {
  const today = parseToday(input.today);
  const monthKey = monthKeyOf(input.year, input.month);
  const isCurrent = input.year === today.year && input.month === today.month;
  const items = indexItems(input.items);
  const pinned = piecesByItem(input, items);
  const result: MonthItemView[] = [];
  for (const entry of input.items) {
    const { item, planYear } = entry;
    if (item.suggestion) continue;
    const pieces = pinned.get(item.id) ?? [];
    const plannedInMonth =
      (planYear === input.year && item.payments.some((payment) => payment.month === input.month)) ||
      (item.kind === "wydatek" &&
        item.refunds.some((refund) => refundFallsIn(planYear, refund, input.year, input.month)));
    const pinnedInMonth = pieces.some((piece) => piece.row.resolvedDate.slice(0, 7) === monthKey);
    const view = viewOf(entry, pieces, today);
    const overdue = isCurrent && (view.status === "zalegla" || view.refundOverdue === true);
    if (plannedInMonth || pinnedInMonth || overdue) {
      result.push({ ...view, plannedInMonth, pinnedInMonth });
    }
  }
  return result;
}

/**
 * The items the pin picker (B7, §4.10) offers a piece dated in `year`: items of the plans of `year`
 * and `year + 1`, and items of the plan of `year − 1` with a refund falling in `year`
 * (`hasRefundIn`), in the order of `items`. Suggestions are left out: a suggestion plans nothing
 * (AC8), and the database refuses a pin on one (B3a's BU018).
 */
export function pinPickerItems(year: number, items: readonly YearItem[]): YearItem[] {
  monthKeyOf(year, 1);
  return items.filter(({ planYear, item }) =>
    !item.suggestion &&
    (planYear === year || planYear === year + 1 ||
      (planYear === year - 1 && item.kind === "wydatek" && hasRefundIn(planYear, item, year))),
  );
}
