/**
 * The pure gap rule of .ai/specs/2026-10-03-sosna-upload-and-own-transfer-pairs.md §4.6
 * (AC35; S10), as amended by .ai/specs/2026-10-25-iskra-sync.md AC9. Dependency-free, no I/O,
 * no clock: the caller reads rows and each account's coverage and calls this.
 *
 * A row is a GAP when all of these hold:
 *   - it is a BOOKED §4.5 candidate: status `BOOK`, resolved on or after 2026-01-01, not
 *     paired, never broken by a member. A pending card hold is a pairing candidate (#141) but
 *     never a gap (spec §4.6 as amended 2026-10-24): it is not yet money that left, and it may
 *     never book, so it is filtered out here on purpose. Nor is a row whose category counts in no
 *     total (#145 W7, `isOutsideTotalsCategory`): it can never be paired, so nothing is missing;
 *   - its counterparty number equals ANOTHER household account's own number;
 *   - that account's coverage spans the whole pairing window around the row's resolved date
 *     (Iskra AC9, amending Sosna AC35's "date plus the window"), that is
 *     `coverage.from <= resolvedDate - windowDays` and `resolvedDate + windowDays <= coverage.to`
 *     (both days inclusive). A row whose window starts before the other account's oldest stored
 *     row is not a gap: its other side may simply predate that account's history.
 *
 * Coverage is the caller's: from the account's oldest stored row to its newest booked row
 * (an uploaded account) or to its last successful sync (a synced one). An account with no
 * coverage (`null`) covers nothing, so a row naming it simply waits.
 *
 * While `windowDays` is null no row is a gap: pairing has not been set up, so nothing can be
 * "missing".
 */
import { warsawDate } from "../calendar.ts";
import { isSplit, toCandidates, type TransactionRow } from "./run.ts";
import {
  isOutsideTotalsCategory,
  PAIRING_EARLIEST_DAY,
  sameNumber,
  type HouseholdAccount,
  type PairCandidate,
} from "./match.ts";

const DAY_PATTERN = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

function dayNumber(day: string): number {
  const match = DAY_PATTERN.exec(day);
  if (!match) throw new Error(`pairs/gaps: not a date: ${day}`);
  const [, year, month, date] = match;
  return Date.UTC(Number(year), Number(month) - 1, Number(date)) / 86_400_000;
}

/** The days an account's data covers, `YYYY-MM-DD`, both inclusive. */
export interface AccountCoverage {
  from: string;
  to: string;
}

/**
 * An account's coverage (§4.6, S10), from what its reader found (#150 P4 round 2: one rule for the
 * app's `src/lib/pairs/gaps.ts` and the scheduled check's reads): from the day of its oldest stored
 * row (any status) to the day of its newest booked row for an uploaded account (`connection_id`
 * null), or to the Warsaw day of its connection's `last_successful_sync_at` for a synced one. `null`
 * when either end is unknown — such an account covers nothing.
 */
export function accountCoverage(input: {
  uploaded: boolean;
  /** `transaction_date_resolved` of the account's oldest row, any status; `null` with no row. */
  oldestDay: string | null;
  /** `transaction_date_resolved` of its newest booked row; read only for an uploaded account. */
  newestBookedDay: string | null;
  /** Its connection's `last_successful_sync_at`; read only for a synced account. */
  lastSuccessfulSyncAt: string | null;
}): AccountCoverage | null {
  const to = input.uploaded
    ? input.newestBookedDay
    : input.lastSuccessfulSyncAt === null
      ? null
      : warsawDate(new Date(input.lastSuccessfulSyncAt));
  return input.oldestDay !== null && to !== null ? { from: input.oldestDay, to } : null;
}

export interface GapAccount extends HouseholdAccount {
  coverage: AccountCoverage | null;
}

export interface FindGapsInput {
  candidates: readonly PairCandidate[];
  accounts: readonly GapAccount[];
  /** `pairing_settings.window_days`; null while pairing is not set up. */
  windowDays: number | null;
}

/** The ids of the gaps, in the order of `candidates`. */
export function findGaps(input: FindGapsInput): string[] {
  const { candidates, accounts, windowDays } = input;
  if (windowDays === null) return [];
  if (!Number.isInteger(windowDays) || windowDays < 0) {
    throw new Error("pairs/gaps: windowDays must be a non-negative integer or null");
  }
  const earliest = dayNumber(PAIRING_EARLIEST_DAY);
  const gaps: string[] = [];
  for (const row of candidates) {
    // Booked only (§4.6 amended): a pending hold is never a gap.
    if (row.status !== "BOOK" || row.paired || row.brokenByMember) continue;
    // #145 W7: a row whose category counts in no total is never paired, so never a gap.
    if (isOutsideTotalsCategory(row)) continue;
    const day = dayNumber(row.resolvedDate);
    if (day < earliest) continue;
    if (row.counterpartyNumber === null) continue;
    const other = accounts.find(
      (account) => account.id !== row.accountId && sameNumber(row.counterpartyNumber, account.ownNumber),
    );
    if (other === undefined || other.coverage === null) continue;
    // Iskra AC9: the other account's coverage must hold the whole window, both sides of the row.
    if (day - windowDays >= dayNumber(other.coverage.from) && day + windowDays <= dayNumber(other.coverage.to)) {
      gaps.push(row.id);
    }
  }
  return gaps;
}

/**
 * Every gap id, from what a reader gathered (#150 P4 round 2: one composition for the app's
 * `src/lib/pairs/gaps.ts` and the scheduled check's reads). `rows`: the booked rows with an account
 * and a counterparty number, resolved on or after `PAIRING_EARLIEST_DAY`, read with `SPLIT_EMBED`.
 * A split transaction is never a gap (split spec AC3): it cannot be paired.
 */
export function gapIdsFrom(input: {
  windowDays: number | null;
  accounts: readonly GapAccount[];
  rows: readonly TransactionRow[];
  pairedIds: ReadonlySet<string>;
  brokenIds: ReadonlySet<string>;
  outsideTotalsCategoryIds: ReadonlySet<string>;
}): Set<string> {
  const candidates = toCandidates(
    input.rows.filter((row) => !isSplit(row)),
    input.pairedIds,
    input.brokenIds,
    input.outsideTotalsCategoryIds,
  );
  return new Set(findGaps({ candidates, accounts: input.accounts, windowDays: input.windowDays }));
}
