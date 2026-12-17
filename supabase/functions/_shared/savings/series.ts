/**
 * The savings screens' numbers (.ai/specs/2026-10-24-savings-detail.md §4.1; AC2–AC8, AC15; task S1,
 * #152): per position and month, the month-end balance, the change, a statement account's parts and
 * interest, and the totals. Formatting and copy are the screens' (task S2).
 *
 * Dependency-free with no I/O and no clock (`today` is an input). Every sum is exact integer grosze
 * (`exactSum`, `_shared/budget/pieces.ts`); a difference is an `exactSum` of the two terms.
 *
 * DATE BASIS: `booking_date` for a statement account's balances, parts and interest alike (§4.1), so
 * a month's parts are the rows its balances move by.
 *
 * PARTS (§4.1). Over a statement account's rows booked in month m (up to today in the current month),
 * each row's CRDT − DBIT goes to exactly one part, checked in this order:
 *   1. odsetki — the row's piece is in the category „Oszczędności - odsetki” (folded name). A split
 *      transaction is read through `splitParts` (`_shared/transactions/split.ts`, the one place a
 *      split becomes parts), so only its part in that category is interest;
 *   2. wpłaty / wypłaty — the row is one side of an own-transfer pair (`transaction_pair_members`):
 *      a CRDT is a deposit, a DBIT a withdrawal;
 *   3. inne — everything else.
 * Interest first, so that the odsetki part and the interest section (AC15) are the same rows. The four
 * sum to the month's rows net. Every row counts, whatever its „Ignoruj w rozliczeniach” switch says:
 * these are movements of a balance, not settlement totals.
 *
 * A MISMATCH BETWEEN ROWS AND BALANCES (AC4b). When m and m−1 stand on the same upload, the change is
 * exactly the month's rows net. When they stand on different uploads, the change differs from the rows
 * net by exactly the older upload's disagreement (its rebuilt balance minus its stated one). That
 * difference is given as `unexplainedMinor` (change − rows net) and is never folded into a part; the
 * position then carries `mismatch` (the newest upload that disagrees), which the screen shows as
 * „saldo nie zgadza się z wyciągiem z {date}”.
 *
 * DECISIONS (/cto, 2026-10-24, after the first S1 round):
 * - Interest before pairing. A piece in the interest category is odsetki even when its row is paired,
 *   so that the odsetki part and the interest section (AC15) count the same rows and never disagree.
 *   The spec lists wpłaty/wypłaty first but does not say what wins when a row is both; a paired row
 *   normally carries an own-transfer category, so the case is rare either way.
 * - Excluded rows count. A row switched to „Ignoruj w rozliczeniach” (`excluded_from_totals`) still
 *   moves the balance, the parts and the interest: these figures rebuild a bank balance, which the
 *   switch does not change; it governs settlement totals only. (The loader does not even read it.)
 * - The rows window is wider than 13 months. Rows are read from 1 January of the oldest shown month's
 *   year (`savingsRowsFrom`), up to 22 months back: 13 months would not cover AC15's „from January to
 *   the month” for a shown month that falls in the previous year.
 * - A non-PLN row degrades, it does not throw. A statement account with any row in the window in a
 *   currency other than PLN gets `currency: "mixed"`: its month-end balances, changes, parts and
 *   interest are `null`, the screen can say so (as the budget's `mixed-currencies`), and the totals
 *   sum the other positions and carry `incomplete: true`. Nothing else in the view breaks. Sosna
 *   files are PLN only (Sosna spec AC6), so only a direct write could cause it.
 * - The archive month's drop is exposed. In an archived item's archive month the item is omitted
 *   (AC8) and has no Zmiana segment, yet the total's change includes its drop (§4.1), so that bar does
 *   not add up to the total; each total carries `archiveDrops` for the screen to name under the
 *   chart line.
 * - An archived item with a balance in no computed month is not in `positions` — one archived before
 *   the window, or one created, filled and archived inside one month (its entry is ignored) — since it
 *   appears only in months where it had a balance (§4.2). Its colour index is still reserved by the
 *   colour order, and its drop, if any, is still in the totals.
 * - Every upload is checked (AC4b), the ones older than the window included: the consistency check
 *   reads the account's whole history (`earlierRows`), while the figures still read only the window.
 */

import { exactSum } from "../budget/pieces.ts";
import { folded } from "../budget/sides.ts";
import { shiftMonth } from "../calendar.ts";
import { signedAmount } from "../month/net.ts";
import { splitParts } from "../transactions/split.ts";
import {
  archiveMonth,
  latestEntryOnOrBefore,
  manualMonthEnd,
  monthEndDate,
  newestUpload,
  requireDay,
  statementMonthEnd,
  uploadMismatch,
  type ManualMonthEnd,
  type StatementMonthEnd,
  type UploadMismatch,
} from "./month-end.ts";
import {
  savingsManualItems,
  savingsPositions,
  savingsStatementAccounts,
  type SavingsPosition,
} from "./positions.ts";
import {
  SAVINGS_CURRENCY,
  type ManualEntryInput,
  type ManualItemInput,
  type SavingsInput,
  type StatementAccountInput,
  type StatementRowInput,
} from "./types.ts";

/** The chart's months (§4.2: „the last 12 months”): the size of its window, and the fewest months
 * computed (the loader computes the whole history, `window.ts` `savingsHistoryMonths`; task S4, #163). */
export const SAVINGS_MONTH_COUNT = 12;

/** The interest category (§4.1), matched by folded name; it exists on production, not in migrations. */
export const INTEREST_CATEGORY_NAME = "Oszczędności - odsetki";

/** The last `count` months up to today's month, oldest first. */
export function savingsMonths(today: string, count: number = SAVINGS_MONTH_COUNT): string[] {
  requireDay(today, "today");
  if (!Number.isSafeInteger(count) || count < 1) throw new Error(`savings: a month count is ≥ 1, got ${count}`);
  const current = today.slice(0, 7);
  return Array.from({ length: count }, (_, index) => shiftMonth(current, index - (count - 1)));
}

/**
 * The first `booking_date` the statement rows must cover for `months`: 1 January of the oldest month's
 * year. That covers the balance of the month before the oldest (it needs rows after that month's end),
 * every month's parts, and the interest „from January to the month” (§4.2) of every month shown. The
 * loader reads the rows from here.
 */
export function savingsRowsFrom(months: readonly string[]): string {
  const oldest = months[0];
  if (oldest === undefined) throw new Error("savings: no months");
  return `${oldest.slice(0, 4)}-01-01`;
}

/** The ids of every category whose folded name is „oszczędności - odsetki” (as `budget/sides.ts`). */
export function interestCategoryIds(categories: readonly { id: string; name: string }[]): Set<string> {
  const wanted = folded(INTEREST_CATEGORY_NAME);
  return new Set(categories.filter((category) => folded(category.name) === wanted).map((category) => category.id));
}

/** A row's pieces: the row itself, or a split transaction's parts in the row's direction. */
function piecesOf(row: StatementRowInput): { categoryId: string | null; signedMinor: number }[] {
  // A direct caller gets a refusal rather than a PLN sum with another currency in it; `buildSavings`
  // never passes such a row (it puts the position into its `mixed` state first).
  if (row.currency !== SAVINGS_CURRENCY) {
    throw new Error(`savings: statement row ${row.id} is in ${row.currency}, not ${SAVINGS_CURRENCY}`);
  }
  // Refuses a negative or non-integer amount; the direction decides the sign, never a number.
  const whole = signedAmount(row);
  if (row.extraParts.length === 0) return [{ categoryId: row.categoryId, signedMinor: whole }];
  return splitParts(row).map((part) => ({
    categoryId: part.categoryId,
    signedMinor: row.direction === "CRDT" ? part.amountMinor : 0 - part.amountMinor,
  }));
}

/** The rows booked from `from` through `through`, both inclusive. */
function rowsIn(rows: readonly StatementRowInput[], from: string, through: string): StatementRowInput[] {
  return rows.filter((row) => {
    requireDay(row.bookingDate, "a row's booking_date");
    return row.bookingDate >= from && row.bookingDate <= through;
  });
}

/** The parts of a statement account's month (§4.1), signed: CRDT positive, DBIT negative. */
export interface ChangeParts {
  /** wpłaty: Σ CRDT of paired rows (≥ 0). */
  depositsMinor: number;
  /** wypłaty: −Σ DBIT of paired rows (≤ 0). */
  withdrawalsMinor: number;
  /** odsetki: CRDT − DBIT of the pieces in the interest category. */
  interestMinor: number;
  /** inne: CRDT − DBIT of every other row. */
  otherMinor: number;
  /** The sum of the four: CRDT − DBIT of every row booked in the month. */
  rowsNetMinor: number;
}

/** §4.1, AC6: the parts over the rows booked in `month`, up to its end date (today in the current one). */
export function statementParts(
  rows: readonly StatementRowInput[],
  month: string,
  today: string,
  interestIds: ReadonlySet<string>,
): ChangeParts {
  const deposits: number[] = [];
  const withdrawals: number[] = [];
  const interest: number[] = [];
  const other: number[] = [];
  for (const row of rowsIn(rows, `${month}-01`, monthEndDate(month, today))) {
    for (const piece of piecesOf(row)) {
      if (piece.categoryId !== null && interestIds.has(piece.categoryId)) interest.push(piece.signedMinor);
      else if (row.paired) (row.direction === "CRDT" ? deposits : withdrawals).push(piece.signedMinor);
      else other.push(piece.signedMinor);
    }
  }
  const depositsMinor = exactSum(deposits);
  const withdrawalsMinor = exactSum(withdrawals);
  const interestMinor = exactSum(interest);
  const otherMinor = exactSum(other);
  return {
    depositsMinor,
    withdrawalsMinor,
    interestMinor,
    otherMinor,
    rowsNetMinor: exactSum([depositsMinor, withdrawalsMinor, interestMinor, otherMinor]),
  };
}

/** AC15: CRDT − DBIT of the interest pieces booked from `from` through `through`. */
export function interestBetween(
  rows: readonly StatementRowInput[],
  from: string,
  through: string,
  interestIds: ReadonlySet<string>,
): number {
  const amounts: number[] = [];
  for (const row of rowsIn(rows, from, through)) {
    for (const piece of piecesOf(row)) {
      if (piece.categoryId !== null && interestIds.has(piece.categoryId)) amounts.push(piece.signedMinor);
    }
  }
  return exactSum(amounts);
}

/** The currencies other than PLN among a statement account's rows booked on or after `rowsFrom`,
 * sorted; empty when every such row is PLN (see DECISIONS, „A non-PLN row degrades”). */
export function foreignCurrencies(rows: readonly StatementRowInput[], rowsFrom: string): string[] {
  const found = new Set<string>();
  for (const row of rows) {
    if (requireDay(row.bookingDate, "a row's booking_date") >= rowsFrom && row.currency !== SAVINGS_CURRENCY) {
      found.add(row.currency);
    }
  }
  return [...found].sort();
}

export interface PositionMonth {
  month: string;
  /** The day the balance is taken at: the month's last day, or today in the current month. */
  endDate: string;
  /** `null` only for a position in the `mixed` currency state (no figure can be given). */
  balance: ManualMonthEnd | StatementMonthEnd | null;
  /**
   * AC5: balance(m) − balance(m−1), deposits and withdrawals included; `null` unless both months have
   * a value — no change in the position's first month with data (§4.1), none when it is omitted, none
   * in the `mixed` state.
   */
  changeMinor: number | null;
  /**
   * In an archived item's archive month only: minus its balance of the month before (§4.1: „the
   * total's change in that month includes its drop”). The item is omitted from that month (AC8), so
   * this is no change of its own and no segment; it is part of the total's change and is listed in
   * the month's `SavingsMonthTotal.archiveDrops`. `null` otherwise.
   */
  archiveDropMinor: number | null;
  /** A statement account's parts, in a month with a balance; `null` for a manual item, no data or
   * the `mixed` state. */
  parts: ChangeParts | null;
  /** `changeMinor − parts.rowsNetMinor` (see the header, AC4b); `null` when either is `null`. */
  unexplainedMinor: number | null;
  /** AC15, statement accounts only: interest in the month and from January to the month; `null` for
   * a manual item or the `mixed` state. */
  interest: { monthMinor: number; yearToDateMinor: number } | null;
}

export interface PositionSeries {
  position: SavingsPosition;
  /**
   * `PLN`, or `mixed` when a statement account has a row in the window in another currency: every
   * month's balance, change, parts and interest are then `null` and `mismatch` is `null` (DECISIONS).
   * A manual position is always `PLN` (`manual_balances_currency_check`).
   */
  currency: typeof SAVINGS_CURRENCY | "mixed";
  /** The other currencies found, sorted; empty unless `currency` is `mixed`. */
  foreignCurrencies: string[];
  /** In the order of `SavingsInput.months`. */
  months: PositionMonth[];
  /** Manual: the month it was archived in (Europe/Warsaw); `null` for an active item or an account. */
  archivedMonth: string | null;
  /** Manual: the latest counted entry on or before today (the detail header); `null` otherwise. */
  latestEntry: ManualEntryInput | null;
  /** Statement: the newest counting upload, the header's „stan na {balanceAsOf}” (§4.3). Read from the
   * upload record itself (always PLN, `account_uploads_currency_check`), so given in the `mixed`
   * state too. */
  newestUpload: { uploadId: string; balanceMinor: number; balanceAsOf: string } | null;
  /** Statement: AC4b, the newest upload that disagrees; `null` when none, for a manual item, or in
   * the `mixed` state. */
  mismatch: UploadMismatch | null;
}

/** An archived item's drop in its archive month (see DECISIONS). */
export interface ArchiveDrop {
  /** `SavingsPosition.key`. */
  key: string;
  name: string;
  /** Minus the item's balance of the month before: ≤ 0. */
  dropMinor: number;
}

export interface SavingsMonthTotal {
  month: string;
  endDate: string;
  /** Σ of the positions with a balance in the month; `null` when none has one. */
  balanceMinor: number | null;
  /** Σ of the positions' changes that exist (data in both months), plus any archive drop; `null` when
   * nothing contributes (§4.1). */
  changeMinor: number | null;
  /** The archive drops inside `changeMinor`, in display order; empty in most months. */
  archiveDrops: ArchiveDrop[];
  /** Σ of `archiveDrops`; `null` when there are none. */
  archiveDropMinor: number | null;
  /** AC15: Σ over statement accounts not in the `mixed` state; `null` when there are no statement
   * accounts at all (no interest section, §4.2). */
  interestMonthMinor: number | null;
  interestYearToDateMinor: number | null;
  /** Some position is in the `mixed` currency state: every sum above leaves it out. */
  incomplete: boolean;
}

export interface SavingsView {
  today: string;
  /** `SavingsInput.months`, oldest first, the last one today's month: from the loader, the whole
   * history (at least 12); a chart shows a 12-month window of it (`window.ts`). */
  months: string[];
  /**
   * AC2: every position, each separately, in display order — except an archived item with a balance
   * in no month of `months` (DECISIONS), which no screen would show.
   */
  positions: PositionSeries[];
  /** In the order of `months`. */
  totals: SavingsMonthTotal[];
  /** At least one statement account (§4.2: no interest section without one). */
  hasStatementAccounts: boolean;
}

function difference(a: number, b: number): number {
  return exactSum([a, 0 - b]);
}

function manualSeries(
  position: SavingsPosition,
  item: ManualItemInput,
  months: readonly string[],
  today: string,
): PositionSeries {
  const archived = archiveMonth(item);
  const series = months.map((month): PositionMonth => {
    const balance = manualMonthEnd(item, month, today);
    const previous = manualMonthEnd(item, shiftMonth(month, -1), today);
    const changeMinor =
      balance.state === "value" && previous.state === "value"
        ? difference(balance.balanceMinor, previous.balanceMinor)
        : null;
    const archiveDropMinor =
      month === archived && previous.state === "value" ? 0 - previous.balanceMinor : null;
    return {
      month,
      endDate: monthEndDate(month, today),
      balance,
      changeMinor,
      archiveDropMinor,
      parts: null,
      unexplainedMinor: null,
      interest: null,
    };
  });
  return {
    position,
    currency: SAVINGS_CURRENCY,
    foreignCurrencies: [],
    months: series,
    archivedMonth: archived,
    latestEntry: latestEntryOnOrBefore(item, today),
    newestUpload: null,
    mismatch: null,
  };
}

function statementSeries(
  position: SavingsPosition,
  account: StatementAccountInput,
  months: readonly string[],
  today: string,
  rowsFrom: string,
  interestIds: ReadonlySet<string>,
): PositionSeries {
  const newest = newestUpload(account.uploads);
  const base = {
    position,
    archivedMonth: null,
    latestEntry: null,
    newestUpload:
      newest === null ? null : { uploadId: newest.id, balanceMinor: newest.balanceMinor, balanceAsOf: newest.balanceAsOf },
  };

  // Only the rows of the window take part: a row before it is never summed (every range starts on or
  // after `rowsFrom`), so it can neither move a figure nor put the position into the mixed state.
  const rows = account.rows.filter((row) => requireDay(row.bookingDate, "a row's booking_date") >= rowsFrom);
  const foreign = foreignCurrencies(rows, rowsFrom);
  if (foreign.length > 0) {
    return {
      ...base,
      currency: "mixed",
      foreignCurrencies: foreign,
      months: months.map(
        (month): PositionMonth => ({
          month,
          endDate: monthEndDate(month, today),
          balance: null,
          changeMinor: null,
          archiveDropMinor: null,
          parts: null,
          unexplainedMinor: null,
          interest: null,
        }),
      ),
      mismatch: null,
    };
  }

  const windowed: StatementAccountInput = { ...account, rows };
  const series = months.map((month): PositionMonth => {
    const balance = statementMonthEnd(windowed, month, today);
    const previous = statementMonthEnd(windowed, shiftMonth(month, -1), today);
    const changeMinor =
      balance.state === "value" && previous.state === "value"
        ? difference(balance.balanceMinor, previous.balanceMinor)
        : null;
    const parts = balance.state === "value" ? statementParts(rows, month, today, interestIds) : null;
    const endDate = monthEndDate(month, today);
    return {
      month,
      endDate,
      balance,
      changeMinor,
      archiveDropMinor: null,
      parts,
      unexplainedMinor: changeMinor === null || parts === null ? null : difference(changeMinor, parts.rowsNetMinor),
      interest: {
        monthMinor: interestBetween(rows, `${month}-01`, endDate, interestIds),
        yearToDateMinor: interestBetween(rows, `${month.slice(0, 4)}-01-01`, endDate, interestIds),
      },
    };
  });
  return {
    ...base,
    currency: SAVINGS_CURRENCY,
    foreignCurrencies: [],
    months: series,
    // Every upload, over every row given, not only the window's (AC4b, „for every upload”).
    mismatch: uploadMismatch(account),
  };
}

function sumOrNull(values: readonly (number | null)[]): number | null {
  const present = values.filter((value): value is number => value !== null);
  return present.length === 0 ? null : exactSum(present);
}

/** An archived item with a balance in no computed month (see DECISIONS; AC7, AC8, §4.2). */
function omittedThroughout(series: PositionSeries): boolean {
  return series.archivedMonth !== null && !series.months.some((cell) => cell.balance?.state === "value");
}

/** Every position's months and the totals, for `input.months` (§4.1, AC2–AC8, AC15). */
export function buildSavings(input: SavingsInput): SavingsView {
  const { today, months, rowsFrom, interestCategoryIds: interestIds } = input;
  requireDay(today, "today");
  requireDay(rowsFrom, "rowsFrom");
  if (months.length === 0) throw new Error("savings: no months");
  for (let index = 1; index < months.length; index += 1) {
    if ((months[index] as string) <= (months[index - 1] as string)) {
      throw new Error("savings: months must be distinct and oldest first");
    }
  }
  // Every month must be computable: none after today's month (`monthEndDate` refuses it), and the rows
  // must reach back far enough for its balances, parts and interest.
  for (const month of months) monthEndDate(month, today);
  if (rowsFrom > savingsRowsFrom(months)) {
    throw new Error(`savings: rows from ${rowsFrom} do not cover ${savingsRowsFrom(months)}`);
  }

  const manual = new Map(savingsManualItems(input.manualItems).map((item) => [item.id, item]));
  const statement = new Map(savingsStatementAccounts(input.statementAccounts).map((account) => [account.id, account]));
  // Every position, the archived ones omitted throughout included: the totals still count their drop.
  const all = savingsPositions(input.manualItems, input.statementAccounts).map((position) =>
    position.kind === "manual"
      ? manualSeries(position, manual.get(position.id) as ManualItemInput, months, today)
      : statementSeries(position, statement.get(position.id) as StatementAccountInput, months, today, rowsFrom, interestIds),
  );
  const hasStatementAccounts = all.some((series) => series.position.kind === "statement");
  const incomplete = all.some((series) => series.currency === "mixed");

  const totals = months.map((month, index): SavingsMonthTotal => {
    const cells = all.map((series) => series.months[index] as PositionMonth);
    const archiveDrops: ArchiveDrop[] = [];
    for (const [at, cell] of cells.entries()) {
      if (cell.archiveDropMinor === null) continue;
      const { key, name } = (all[at] as PositionSeries).position;
      archiveDrops.push({ key, name, dropMinor: cell.archiveDropMinor });
    }
    const interestCells = cells.filter((cell) => cell.interest !== null);
    return {
      month,
      endDate: monthEndDate(month, today),
      balanceMinor: sumOrNull(cells.map((cell) => (cell.balance?.state === "value" ? cell.balance.balanceMinor : null))),
      changeMinor: sumOrNull(cells.flatMap((cell) => [cell.changeMinor, cell.archiveDropMinor])),
      archiveDrops,
      archiveDropMinor: sumOrNull(archiveDrops.map((drop) => drop.dropMinor)),
      interestMonthMinor: hasStatementAccounts ? exactSum(interestCells.map((cell) => cell.interest!.monthMinor)) : null,
      interestYearToDateMinor: hasStatementAccounts
        ? exactSum(interestCells.map((cell) => cell.interest!.yearToDateMinor))
        : null,
      incomplete,
    };
  });

  const positions = all.filter((series) => !omittedThroughout(series));
  return { today, months: [...months], positions, totals, hasStatementAccounts };
}
