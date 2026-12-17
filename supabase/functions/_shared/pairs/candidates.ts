/**
 * The candidate rule of .ai/specs/2026-10-03-sosna-upload-and-own-transfer-pairs.md §4.5
 * (AC33; S15), for "Połącz". Dependency-free, no I/O, no clock. Reuses `match.ts`'s types.
 * The write is `link_own_transfer_pair` (20261005100000), which re-checks all of this; THIS FILE
 * AND `own_transfer_pair_problem` MUST CHANGE TOGETHER.
 *
 * Candidates for one unpaired row: rows on ANOTHER household account, the same amount and
 * currency, the opposite direction, status `BOOK` or a pending card hold (#141, AC44:
 * `isPairableStatus`; the row itself likewise), both resolved on or after 2026-01-01, both
 * unpaired, within `windowDays` of the row. Rows a member broke ARE included (AC33: a member may
 * relink what they unpaired). A row whose category counts in no total (#145 W6,
 * `isOutsideTotalsCategory`) is never a candidate, and has none itself. Ordered by date distance, then date, then id. While `windowDays`
 * is null: none.
 */
import {
  isOutsideTotalsCategory,
  isPairableStatus,
  PAIRING_EARLIEST_DAY,
  sameNumber,
  type HouseholdAccount,
  type PairCandidate,
} from "./match.ts";

const DAY_PATTERN = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

function dayNumber(day: string): number {
  const match = DAY_PATTERN.exec(day);
  if (!match) throw new Error(`pairs/candidates: not a date: ${day}`);
  const [, year, month, date] = match;
  return Date.UTC(Number(year), Number(month) - 1, Number(date)) / 86_400_000;
}

export interface FindLinkCandidatesInput {
  row: PairCandidate;
  /** Any rows; the row itself and non-candidates are dropped here. */
  others: readonly PairCandidate[];
  /** `pairing_settings.window_days`; null while pairing is not set up. */
  windowDays: number | null;
}

export function findLinkCandidates(input: FindLinkCandidatesInput): PairCandidate[] {
  const { row, others, windowDays } = input;
  if (windowDays === null) return [];
  if (!Number.isInteger(windowDays) || windowDays < 0) {
    throw new Error("pairs/candidates: windowDays must be a non-negative integer or null");
  }
  const earliest = dayNumber(PAIRING_EARLIEST_DAY);
  const rowDay = dayNumber(row.resolvedDate);
  if (!isPairableStatus(row) || row.paired || rowDay < earliest || isOutsideTotalsCategory(row)) return [];

  return others
    .filter((o) => {
      if (o.id === row.id || o.accountId === row.accountId) return false;
      if (!isPairableStatus(o) || o.paired || isOutsideTotalsCategory(o)) return false;
      if (o.direction === row.direction) return false;
      if (o.amountMinor !== row.amountMinor || o.currency !== row.currency) return false;
      const day = dayNumber(o.resolvedDate);
      return day >= earliest && Math.abs(day - rowDay) <= windowDays;
    })
    .sort((a, b) => {
      const da = Math.abs(dayNumber(a.resolvedDate) - rowDay);
      const db = Math.abs(dayNumber(b.resolvedDate) - rowDay);
      if (da !== db) return da - db;
      const d = dayNumber(a.resolvedDate) - dayNumber(b.resolvedDate);
      if (d !== 0) return d;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });
}

export interface LooksLikeOwnTransferInput {
  row: PairCandidate;
  accounts: readonly HouseholdAccount[];
  ownTransferCategoryIds: ReadonlySet<string>;
}

/** S15: an own-transfer category, or a counterparty number equal to another household account's own
 * number. Never a row whose category counts in no total (#145 W6): it cannot be paired, so it is not
 * offered „Połącz z drugą stroną". */
export function looksLikeOwnTransfer(input: LooksLikeOwnTransferInput): boolean {
  const { row, accounts, ownTransferCategoryIds } = input;
  if (isOutsideTotalsCategory(row)) return false;
  if (row.categoryId !== null && ownTransferCategoryIds.has(row.categoryId)) return true;
  return accounts.some(
    (a) => a.id !== row.accountId && sameNumber(row.counterpartyNumber, a.ownNumber),
  );
}
