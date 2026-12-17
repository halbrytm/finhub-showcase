/**
 * Month-end balances of savings positions and the statement consistency check
 * (.ai/specs/2026-10-24-savings-detail.md §4.1 „Month-end balance”, „Consistency check”, „No data”;
 * AC3, AC4, AC4a, AC4b, AC7, AC8; task S1, #152).
 *
 * Dependency-free with no I/O, and no clock: `today` (Europe/Warsaw, `YYYY-MM-DD`) is an input. Every
 * sum is exact integer grosze (`exactSum`, which refuses a result outside the safe range).
 *
 * SAME-DAY ORDER (statement accounts). `account_uploads.balance_minor` is the balance after the FIRST
 * row in file order on the file's newest booking day, and `balance_as_of` is that day
 * (`_shared/sosna/parse.ts`: `rows.find((row) => row.bookingDate === newestBookingDate)`). A Sosna
 * file lists the newest operation first, so that first row is the day's last operation and every row
 * booked on `balance_as_of` is already inside the balance (spec §4.1, AC4). The file order itself is
 * not stored on a row (`upload_sosna_file` inserts `order by "entryReference"` and keeps no
 * per-row balance, migration 20261004140000), and it is not needed: the rows subtracted are those
 * booked strictly after the month's end and on or before `balance_as_of`, so a day is either wholly
 * subtracted or wholly kept, never split.
 */

import { exactSum } from "../budget/pieces.ts";
import { shiftMonth, warsawDate } from "../calendar.ts";
import { signedAmount } from "../month/net.ts";
import { compareInstants, instantMicros } from "../seen/instant.ts";
import {
  SAVINGS_CURRENCY,
  type ManualEntryInput,
  type ManualItemInput,
  type StatementAccountInput,
  type StatementRowInput,
  type UploadInput,
} from "./types.ts";

const DAY_PATTERN = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

export function requireDay(value: string, what: string): string {
  if (!DAY_PATTERN.test(value)) throw new Error(`savings: ${what} is not a YYYY-MM-DD day: ${value}`);
  return value;
}

function requireMonth(value: string): string {
  if (!MONTH_PATTERN.test(value)) throw new Error(`savings: not a month key: ${value}`);
  return value;
}

function dayOfUtc(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** The calendar day before `day`, by UTC arithmetic on the date alone (no zone can move it). */
export function previousDay(day: string): string {
  requireDay(day, "a day");
  return dayOfUtc(Date.parse(`${day}T00:00:00.000Z`) - 24 * 60 * 60 * 1000);
}

/** The last day of `month`. */
export function lastDayOf(month: string): string {
  requireMonth(month);
  return previousDay(`${shiftMonth(month, 1)}-01`);
}

/**
 * The day a month's balance is taken at (§4.1): its last day, or today for the current month. A month
 * after today's month has no balance yet and is refused.
 */
export function monthEndDate(month: string, today: string): string {
  requireMonth(month);
  requireDay(today, "today");
  const current = today.slice(0, 7);
  if (month > current) throw new Error(`savings: month ${month} is after today's month ${current}`);
  return month === current ? today : lastDayOf(month);
}

// ---------------------------------------------------------------------------
// Manual positions (AC3, AC8)
// ---------------------------------------------------------------------------

/** The month (Europe/Warsaw) an item was archived in; `null` for an active item. */
export function archiveMonth(item: Pick<ManualItemInput, "archivedAt">): string | null {
  if (item.archivedAt === null) return null;
  // Through `instantMicros`, which reads every form PostgREST and Postgres write (microseconds, a
  // space for `T`, `+00`), and refuses anything else; whole milliseconds are enough for a month.
  return warsawDate(new Date(Number(instantMicros(item.archivedAt) / 1000n))).slice(0, 7);
}

/**
 * The entries that count (§4.1): all of them for an active item; for an archived one, only those
 * dated before its archive month — an entry dated in or after that month is ignored.
 */
export function countedEntries(item: ManualItemInput): ManualEntryInput[] {
  const archived = archiveMonth(item);
  return item.entries.filter((entry) => {
    requireDay(entry.asOf, "a manual entry's as_of");
    if (!Number.isSafeInteger(entry.amountMinor) || entry.amountMinor < 0) {
      throw new Error(`savings: a manual balance is a non-negative integer of grosze, got ${entry.amountMinor}`);
    }
    return archived === null || entry.asOf.slice(0, 7) < archived;
  });
}

/** The latest counted entry dated on or before `day`; `null` when none. */
export function latestEntryOnOrBefore(item: ManualItemInput, day: string): ManualEntryInput | null {
  let latest: ManualEntryInput | null = null;
  for (const entry of countedEntries(item)) {
    if (entry.asOf <= day && (latest === null || entry.asOf > latest.asOf)) latest = entry;
  }
  return latest;
}

export type ManualMonthEnd =
  /** `entryAsOf` is the `as_of` of the entry that carries: in the month when it was updated then,
   * earlier when it carries (spec §4.3, „bez aktualizacji — stan z {date}”). */
  | { state: "value"; balanceMinor: number; entryAsOf: string }
  /** An active item before its first entry (§4.1 „No data”, AC7). */
  | { state: "no-data" }
  /** An archived item in or after its archive month (AC8), or before its first entry (AC7, §4.2:
   * it appears only in months where it had a balance). */
  | { state: "omitted" };

/**
 * AC3, AC8: the amount of the latest entry dated on or before the month's end (today for the current
 * month) — several in a month, the latest wins; none in the month, the previous one carries. An
 * archived item carries only up to the month before its archive month and is omitted from it on, and
 * in any month without a balance (AC7).
 */
export function manualMonthEnd(item: ManualItemInput, month: string, today: string): ManualMonthEnd {
  const end = monthEndDate(month, today);
  const archived = archiveMonth(item);
  if (archived !== null && month >= archived) return { state: "omitted" };
  const entry = latestEntryOnOrBefore(item, end);
  // AC7, §4.2: an archived item appears only in months where it had a balance, so before its first
  // entry it is omitted too, not „brak danych”.
  if (entry === null) return archived !== null ? { state: "omitted" } : { state: "no-data" };
  return { state: "value", balanceMinor: entry.amountMinor, entryAsOf: entry.asOf };
}

// ---------------------------------------------------------------------------
// Statement accounts (AC4, AC4a, AC4b)
// ---------------------------------------------------------------------------

function requireRow(row: StatementRowInput): StatementRowInput {
  requireDay(row.bookingDate, "a row's booking_date");
  // Sosna files are PLN only (the parser refuses any other currency, Sosna spec AC6); a row in
  // another currency cannot be added to a PLN balance and is refused rather than summed. A screen
  // never reaches this: `buildSavings` puts such a position into its `mixed` state first and calls
  // nothing here for it.
  if (row.currency !== SAVINGS_CURRENCY) {
    throw new Error(`savings: statement row ${row.id} is in ${row.currency}, not ${SAVINGS_CURRENCY}`);
  }
  // Refuses a negative or non-integer amount.
  signedAmount(row);
  return row;
}

/** Σ CRDT − Σ DBIT of the rows booked strictly after `after` and on or before `through`. */
export function rowsNetBetween(rows: readonly StatementRowInput[], after: string, through: string): number {
  // Only the rows in the range are checked for their currency: a row outside it adds nothing.
  return exactSum(
    rows
      .filter((row) => requireDay(row.bookingDate, "a row's booking_date") > after && row.bookingDate <= through)
      .map(requireRow)
      .map((row) => signedAmount(row)),
  );
}

/**
 * The uploads that count, oldest `balance_as_of` first: of several with the same `balance_as_of`,
 * only the latest `uploaded_at` (§4.1, as `currentBalanceUpload` in `src/lib/sosna/accounts.ts`).
 */
export function effectiveUploads(uploads: readonly UploadInput[]): UploadInput[] {
  const byDay = new Map<string, UploadInput>();
  for (const upload of uploads) {
    requireDay(upload.balanceAsOf, "an upload's balance_as_of");
    if (!Number.isSafeInteger(upload.balanceMinor)) {
      throw new Error(`savings: an upload balance is a safe integer of grosze, got ${upload.balanceMinor}`);
    }
    const held = byDay.get(upload.balanceAsOf);
    if (held === undefined || compareInstants(upload.uploadedAt, held.uploadedAt) > 0) {
      byDay.set(upload.balanceAsOf, upload);
    }
  }
  return [...byDay.values()].sort((a, b) => (a.balanceAsOf < b.balanceAsOf ? -1 : 1));
}

/** The newest upload that counts: the account's current balance and „stan na” (§4.3). */
export function newestUpload(uploads: readonly UploadInput[]): UploadInput | null {
  const effective = effectiveUploads(uploads);
  return effective[effective.length - 1] ?? null;
}

/** An upload's balance rebuilt back to the end of `day` (`day` ≤ its `balance_as_of`). */
export function rebuiltBalance(upload: UploadInput, rows: readonly StatementRowInput[], day: string): number {
  if (day > upload.balanceAsOf) {
    throw new Error(`savings: cannot rebuild ${upload.balanceAsOf}'s balance forward to ${day}`);
  }
  return exactSum([upload.balanceMinor, 0 - rowsNetBetween(rows, day, upload.balanceAsOf)]);
}

export type StatementMonthEnd =
  | {
      state: "value";
      balanceMinor: number;
      /** The upload the balance is anchored to: the earliest counting upload whose `balance_as_of` is on
       * or after the month's end, or the newest one when it carries. */
      anchorUploadId: string;
      /** AC4a: the newest upload's `balance_as_of` when the month's end is after it (the balance
       * carries, „do wyciągu z {date}”); `null` otherwise. */
      carriedFrom: string | null;
    }
  /** Before the month of the account's oldest row, or an account with no upload (§4.1, AC7). */
  | { state: "no-data" };

/**
 * AC4, AC4a. The balance at the month's end (today for the current month): the earliest upload whose
 * `balance_as_of` ≥ that day, minus the account's rows booked after that day up to and including the
 * upload's `balance_as_of`; after the newest upload's `balance_as_of`, its balance carries. No data
 * before the month of the account's oldest row.
 */
export function statementMonthEnd(account: StatementAccountInput, month: string, today: string): StatementMonthEnd {
  const end = monthEndDate(month, today);
  if (account.oldestBookingDate === null) return { state: "no-data" };
  requireDay(account.oldestBookingDate, "an account's oldest booking_date");
  if (month < account.oldestBookingDate.slice(0, 7)) return { state: "no-data" };
  const uploads = effectiveUploads(account.uploads);
  if (uploads.length === 0) return { state: "no-data" };
  const anchor = uploads.find((upload) => upload.balanceAsOf >= end);
  if (anchor === undefined) {
    const newest = uploads[uploads.length - 1] as UploadInput;
    return { state: "value", balanceMinor: newest.balanceMinor, anchorUploadId: newest.id, carriedFrom: newest.balanceAsOf };
  }
  return {
    state: "value",
    balanceMinor: rebuiltBalance(anchor, account.rows, end),
    anchorUploadId: anchor.id,
    carriedFrom: null,
  };
}

/** AC4b: an upload whose balance the next newer upload does not rebuild. */
export interface UploadMismatch {
  uploadId: string;
  /** The `balance_as_of` the warning names („saldo nie zgadza się z wyciągiem z {date}”). */
  balanceAsOf: string;
  /** The upload's own `balance_minor`. */
  statedMinor: number;
  /** The balance rebuilt at `balanceAsOf` from the next newer upload. */
  rebuiltMinor: number;
}

/** Every row given for an account: its window rows and its earlier rows (`earlierRows`). */
export function allRowsOf(account: Pick<StatementAccountInput, "rows" | "earlierRows">): StatementRowInput[] {
  return [...account.rows, ...(account.earlierRows ?? [])];
}

/**
 * AC4b. For EVERY counting upload but the newest, its balance rebuilt at its `balance_as_of` from the
 * next newer counting upload must equal its `balance_minor`. Returns the NEWEST upload that disagrees
 * (§4.1), or `null`.
 *
 * The rebuild reads every row given for the account — `rows` and `earlierRows` together, the loader
 * reads the whole history of the statement accounts for this (`src/lib/savings/data.ts`) — so an
 * upload older than the figures' window is checked like any other. One case cannot be checked: a pair
 * whose rows include one in a currency other than PLN cannot be rebuilt in PLN, so that pair is
 * skipped (inside the window the position is in the `mixed` state anyway, and has no mismatch).
 *
 * Months are not re-anchored on a mismatch: §4.1's rule already anchors every month on the earliest
 * upload covering it, so the months up to a disagreeing upload's day stand on that upload.
 */
export function uploadMismatch(account: StatementAccountInput): UploadMismatch | null {
  const rows = allRowsOf(account);
  const uploads = effectiveUploads(account.uploads);
  for (let index = uploads.length - 2; index >= 0; index -= 1) {
    const older = uploads[index] as UploadInput;
    const newer = uploads[index + 1] as UploadInput;
    const between = rows.filter(
      (row) => requireDay(row.bookingDate, "a row's booking_date") > older.balanceAsOf && row.bookingDate <= newer.balanceAsOf,
    );
    if (between.some((row) => row.currency !== SAVINGS_CURRENCY)) continue;
    const rebuilt = rebuiltBalance(newer, between, older.balanceAsOf);
    if (rebuilt !== older.balanceMinor) {
      return { uploadId: older.id, balanceAsOf: older.balanceAsOf, statedMinor: older.balanceMinor, rebuiltMinor: rebuilt };
    }
  }
  return null;
}
