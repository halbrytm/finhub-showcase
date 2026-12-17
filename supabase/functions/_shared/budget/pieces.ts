/**
 * Counted pieces and the base net (.ai/specs/2026-10-19-budget-2027.md §4.1, §4.3; task B5a).
 *
 * A **piece** is what can be pinned or flagged: an unsplit transaction, a split transaction's
 * remainder, or one of its extra parts (§4.3). A **counted piece** is a piece Miesiąc counts: the
 * rows are expanded by `expandSplits` (`_shared/transactions/split.ts`, the one place a split
 * becomes parts) and the ones `isOutsideTotals` (`_shared/month/net.ts`) leaves out are dropped. A
 * piece is in month m by its `resolvedDate` (§4.1, R04).
 *
 * It writes no netting rule of its own (§9). A net on a side is 4.1's — *Wydatki* = Σ DBIT − Σ
 * CRDT, *Przychody* = Σ CRDT − Σ DBIT — summed from `signedAmount` (which also refuses an invalid
 * amount), and whether a month's figures exist at all is `categoryFlows`' own currency check, so it
 * is the same decision Miesiąc takes (`mixed-currencies`, §3 last bullet, §8).
 *
 * Dependency-free with no I/O (AGENTS.md, "Domain logic goes in supabase/functions/_shared/").
 * Integer grosze throughout; there is no clock — the year and the month are inputs.
 */

import {
  categoryFlows,
  isMixedCurrencies,
  isOutsideTotals,
  signedAmount,
  type MixedCurrencies,
} from "../month/net.ts";
import { expandSplits, type PartRow } from "../transactions/split.ts";
import {
  PLAN_CURRENCY,
  type CountedSide,
  type ItemKind,
  type PieceInput,
  type PiecePart,
  type Side,
} from "./types.ts";

/** One counted piece. */
export interface Piece {
  /** `pieceKey(transactionId, part)`: unique among the pieces of any set of rows. */
  key: string;
  /** `transactions.id`. */
  transactionId: string;
  /** `null` for an unsplit transaction or a split one's remainder, else the part's category id. */
  part: PiecePart;
  /** The piece as `expandSplit` gives it: its `categoryId` and `amountMinor` are the piece's, its
   * direction, currency, date and the rest are its transaction's. */
  row: PartRow;
  /** Its category's side in the plan (`PieceInput.sides`); `null` for a piece with no category. */
  side: Side | null;
  /** The item it is pinned to, or `null`. */
  pin: { itemId: string; itemKind: ItemKind } | null;
  /** It carries a *jednorazowy* flag. Never `true` together with a `pin`. */
  flagged: boolean;
}

/** The key of a piece: the transaction id alone for an unsplit transaction or a remainder, else the
 * transaction id and the part's category id. Both are uuids, which hold no `:`. */
export function pieceKey(transactionId: string, part: PiecePart): string {
  return part === null ? transactionId : `${transactionId}:${part}`;
}

/** The part of a row out of `expandSplit` (§4.3): `null` when the transaction is unsplit or the row
 * is its remainder (its category is the split's remainder category), else the part's category. */
export function partOf(row: PartRow): PiecePart {
  if (row.split === undefined) return null;
  return row.categoryId === row.split.remainderCategoryId ? null : row.categoryId;
}

/** `YYYY-MM` of a plan month, as `resolvedDate` begins (`_shared/calendar.ts`'s month key). */
export function monthKeyOf(year: number, month: number): string {
  if (!Number.isInteger(year) || year < 1000 || year > 9999) {
    throw new Error(`budget: a year is a four-digit integer, got ${year}`);
  }
  if (!Number.isInteger(month) || month < 1 || month > 12) {
    throw new Error(`budget: a month is an integer 1–12, got ${month}`);
  }
  return `${year}-${String(month).padStart(2, "0")}`;
}

interface Marks {
  pins: Map<string, { itemId: string; itemKind: ItemKind }>;
  flags: Set<string>;
}

function marksOf(input: PieceInput): Marks {
  const pins = new Map<string, { itemId: string; itemKind: ItemKind }>();
  for (const pin of input.pins) {
    const key = pieceKey(pin.transactionId, pin.part);
    if (pins.has(key)) throw new Error(`budget: piece ${key} is pinned twice`);
    pins.set(key, { itemId: pin.itemId, itemKind: pin.itemKind });
  }
  const flags = new Set<string>();
  for (const flag of input.flags) {
    const key = pieceKey(flag.transactionId, flag.part);
    if (pins.has(key)) throw new Error(`budget: piece ${key} is both pinned and flagged`);
    flags.add(key);
  }
  return { pins, flags };
}

function toPiece(row: PartRow, input: PieceInput, marks: Marks): Piece {
  // Refuses a negative or non-integer amount, as every netting function of `net.ts` does.
  signedAmount(row);
  const part = partOf(row);
  const key = pieceKey(row.id, part);
  let side: Side | null = null;
  if (row.categoryId !== null) {
    const found = input.sides.get(row.categoryId);
    if (found === undefined) {
      throw new Error(`budget: category ${row.categoryId} has no side in the plan`);
    }
    side = found;
  }
  return {
    key,
    transactionId: row.id,
    part,
    row,
    side,
    pin: marks.pins.get(key) ?? null,
    flagged: marks.flags.has(key),
  };
}

/**
 * The counted pieces of `year`'s twelve months in one pass over the rows: index `m − 1` holds month
 * m's, each in the order of the rows (a split's parts where its transaction stood). For callers
 * that need every month of a year (B4a's prefill, B6's import).
 */
export function countedPiecesOfYear(input: PieceInput, year: number): Piece[][] {
  const prefix = `${monthKeyOf(year, 1).slice(0, 4)}-`;
  const marks = marksOf(input);
  const months: Piece[][] = Array.from({ length: 12 }, () => []);
  for (const row of expandSplits(input.rows)) {
    if (isOutsideTotals(row)) continue;
    if (!row.resolvedDate.startsWith(prefix)) continue;
    const month = Number(row.resolvedDate.slice(5, 7));
    if (!Number.isInteger(month) || month < 1 || month > 12) {
      throw new Error(`budget: transaction ${row.id} has an invalid date ${row.resolvedDate}`);
    }
    (months[month - 1] as Piece[]).push(toPiece(row, input, marks));
  }
  return months;
}

/** The counted pieces of month `month` (1–12) of `year`, in the order of the rows. */
export function countedPieces(input: PieceInput, year: number, month: number): Piece[] {
  const key = monthKeyOf(year, month);
  const marks = marksOf(input);
  const pieces: Piece[] = [];
  for (const row of expandSplits(input.rows)) {
    if (isOutsideTotals(row)) continue;
    if (row.resolvedDate.slice(0, 7) !== key) continue;
    pieces.push(toPiece(row, input, marks));
  }
  return pieces;
}

/**
 * `mixed-currencies` when the pieces are not all in the plan's currency, else `null`. The decision
 * is `categoryFlows`' — the one Miesiąc takes over the same expanded, counted rows — so the budget
 * has no figures for a month exactly when Miesiąc has none (§8).
 */
export function mixedCurrenciesOf(pieces: readonly Piece[]): MixedCurrencies | null {
  const flows = categoryFlows(
    pieces.map((piece) => piece.row),
    PLAN_CURRENCY,
  );
  return isMixedCurrencies(flows) ? flows : null;
}

/**
 * The exact sum of integer grosze. Accumulated as a `bigint`, so an intermediate sum past
 * `Number.MAX_SAFE_INTEGER` loses nothing (each input is safe, B1 bounds a line amount to 15
 * digits, but many of them can pass 2^53 on the way to a small result); a result outside the safe
 * range is refused loudly rather than returned rounded.
 */
export function exactSum(values: Iterable<number>): number {
  let total = 0n;
  for (const value of values) {
    if (!Number.isSafeInteger(value)) {
      throw new Error(`budget: an amount is a safe integer of grosze, got ${value}`);
    }
    total += BigInt(value);
  }
  const result = Number(total);
  if (!Number.isSafeInteger(result)) {
    throw new Error(`budget: a sum of grosze is outside the safe integer range, got ${total}`);
  }
  return result;
}

/**
 * The net of `pieces` on `side` (§4.1): *Wydatki* = Σ DBIT − Σ CRDT, *Przychody* = Σ CRDT − Σ DBIT.
 * A signed integer in the side's own orientation — positive is money spent on the *Wydatki* side,
 * money received on the *Przychody* side; below zero only when the other direction outweighs it (a
 * month of refunds with no spend). Takes the pieces as given: which ones belong is the caller's.
 */
export function netOn(side: CountedSide, pieces: Iterable<Piece>): number {
  const creditMinusDebit = exactSum(Array.from(pieces, (piece) => signedAmount(piece.row)));
  // `0 - x` rather than `-x`, so that an empty or balanced set is `0`, never `-0`.
  return side === "przychody" ? creditMinusDebit : 0 - creditMinusDebit;
}

/** A category's base net in one month. */
export interface BaseNet {
  categoryId: string;
  /** The category's side; *poza planem* categories have no base net. */
  side: CountedSide;
  /** 4.1's net of its counted pieces in the month that are neither pinned nor flagged. */
  netMinor: number;
}

/** A category's base pieces in one month: its counted pieces that are neither pinned nor flagged. */
interface BaseGroup {
  side: CountedSide;
  pieces: Piece[];
}

/**
 * The one definition of „base” (§4.1): of one month's counted pieces, those that are neither pinned
 * nor flagged, grouped by category, *Wydatki* and *Przychody* categories only. Pieces with no
 * category or on the *poza planem* side have none. `baseNets` and `baseFlows` both read it.
 */
function baseGroups(pieces: readonly Piece[]): Map<string, BaseGroup> {
  const groups = new Map<string, BaseGroup>();
  for (const piece of pieces) {
    if (piece.pin !== null || piece.flagged) continue;
    const categoryId = piece.row.categoryId;
    if (categoryId === null || piece.side === null || piece.side === "poza_planem") continue;
    const group = groups.get(categoryId) ?? { side: piece.side, pieces: [] };
    group.pieces.push(piece);
    groups.set(categoryId, group);
  }
  return groups;
}

/**
 * The **base net** (§4.1) of every *Wydatki* or *Przychody* category among `pieces` — one month's
 * counted pieces — keyed by category id: the net, on the category's side, of its pieces that are
 * neither pinned nor flagged. A category with no such piece is absent (its base net is 0). Pieces
 * with no category or on the *poza planem* side have none. `mixed-currencies` when the month's
 * counted pieces are not all in the plan's currency, as Miesiąc decides it (§8).
 */
export function baseNets(pieces: readonly Piece[]): Map<string, BaseNet> | MixedCurrencies {
  const mixed = mixedCurrenciesOf(pieces);
  if (mixed !== null) return mixed;
  const result = new Map<string, BaseNet>();
  for (const [categoryId, group] of baseGroups(pieces)) {
    result.set(categoryId, {
      categoryId,
      side: group.side,
      netMinor: netOn(group.side, group.pieces),
    });
  }
  return result;
}

/** `baseNets` for each month of `year`, index `m − 1` for month m, from one pass over the rows. */
export function baseNetsOfYear(
  input: PieceInput,
  year: number,
): (Map<string, BaseNet> | MixedCurrencies)[] {
  return countedPiecesOfYear(input, year).map(baseNets);
}

/** A category's base pieces in one month, the two directions apart. */
export interface BaseFlow {
  categoryId: string;
  /** The category's side; *poza planem* categories have no base pieces. */
  side: CountedSide;
  /** Σ DBIT of the same pieces `baseNets` nets, grosze, ≥ 0. */
  debitMinor: number;
  /** Σ CRDT of the same pieces, grosze, ≥ 0. */
  creditMinor: number;
}

/**
 * The DBIT and CRDT sums of the base pieces (§4.1) of every *Wydatki* or *Przychody* category among
 * `pieces` — one month's counted pieces — keyed by category id. The same pieces as `baseNets`
 * (`baseGroups`, one definition of „base”), for the refunded branch of the prefill (§4.7, AC45:
 * the amount from DBIT only, the refund row from CRDT only). On the *Wydatki* side
 * `debitMinor − creditMinor` is exactly `baseNets`' net. A category with no base piece is absent.
 * `mixed-currencies` exactly when `baseNets` gives it.
 */
export function baseFlows(pieces: readonly Piece[]): Map<string, BaseFlow> | MixedCurrencies {
  const mixed = mixedCurrenciesOf(pieces);
  if (mixed !== null) return mixed;
  const result = new Map<string, BaseFlow>();
  for (const [categoryId, group] of baseGroups(pieces)) {
    const debits: number[] = [];
    const credits: number[] = [];
    for (const piece of group.pieces) {
      // Refuses an invalid amount, as `netOn` does; the direction decides, never a sign.
      signedAmount(piece.row);
      (piece.row.direction === "DBIT" ? debits : credits).push(piece.row.amountMinor);
    }
    result.set(categoryId, {
      categoryId,
      side: group.side,
      debitMinor: exactSum(debits),
      creditMinor: exactSum(credits),
    });
  }
  return result;
}

/** `baseFlows` for each month of `year`, index `m − 1` for month m, from one pass over the rows. */
export function baseFlowsOfYear(
  input: PieceInput,
  year: number,
): (Map<string, BaseFlow> | MixedCurrencies)[] {
  return countedPiecesOfYear(input, year).map(baseFlows);
}
