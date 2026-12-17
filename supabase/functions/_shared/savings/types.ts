/**
 * The inputs of the savings computations (.ai/specs/2026-10-24-savings-detail.md §4.1, §6; task S1,
 * #152): what the loader (`src/lib/savings/data.ts`) reads, in the shape the pure functions take.
 *
 * Dependency-free with no I/O (AGENTS.md, "Domain logic goes in supabase/functions/_shared/"). Money
 * is integer grosze plus the currency; every figure here is PLN (spec §3: other currencies are out of
 * scope; `manual_balances.currency` and `account_uploads.currency` are constrained to PLN). Dates are
 * `YYYY-MM-DD`, instants are `timestamptz` strings as PostgREST returns them.
 */

import type { Direction } from "../money.ts";
import type { SplitPart } from "../transactions/filter.ts";

/** The one currency of the savings screens (spec §3, last bullet). */
export const SAVINGS_CURRENCY = "PLN";

/** One `manual_balances` row. */
export interface ManualEntryInput {
  /** `as_of`, `YYYY-MM-DD` ("Stan na"). */
  asOf: string;
  /** `amount_minor`, unsigned grosze (`manual_balances_amount_check`). */
  amountMinor: number;
}

/** One `manual_items` row with every entry it has, archived items included (spec §7). */
export interface ManualItemInput {
  id: string;
  name: string;
  /** `item_group`; only `oszczednosci` is a savings position (§4.1). */
  itemGroup: string;
  /** `position`: the display order of manual positions (brief §1). */
  position: number;
  /** `created_at`: the colour order (§4.1 „Colours”). */
  createdAt: string;
  /** `archived_at`, or `null` for an active item. */
  archivedAt: string | null;
  /** Every entry of the item, in any order. */
  entries: readonly ManualEntryInput[];
}

/** One `account_uploads` row, without its file. */
export interface UploadInput {
  id: string;
  /** Grosze, signed as stored: the balance after the first row in file order on `balanceAsOf`
   * (Sosna spec AC13). */
  balanceMinor: number;
  /** `YYYY-MM-DD`: the file's newest booking day (`_shared/sosna/parse.ts`). */
  balanceAsOf: string;
  uploadedAt: string;
}

/** One `transactions` row of a statement account, as far as balances, parts and interest read it. */
export interface StatementRowInput {
  id: string;
  /** `booking_date`: the date basis of statement accounts (§4.1). */
  bookingDate: string;
  direction: Direction;
  /** Unsigned grosze. */
  amountMinor: number;
  currency: string;
  /** `category_id`; for a split transaction, the remainder's category. */
  categoryId: string | null;
  /** The row has a `transaction_pair_members` row: one side of an own-transfer pair. */
  paired: boolean;
  /** `transaction_split_parts`, in any order; empty for a plain transaction. */
  extraParts: readonly SplitPart[];
}

/** An uploaded (statement) account with its uploads and the rows the loader read. */
export interface StatementAccountInput {
  id: string;
  /** `accounts.display_name`. */
  name: string;
  uploads: readonly UploadInput[];
  /** The account's rows with `booking_date` on or after `SavingsInput.rowsFrom` (exactly the window — no overlap with `earlierRows`: the AC4b check sums both, so a row in both is counted twice): what
   * the figures are computed from. */
  rows: readonly StatementRowInput[];
  /** The account's rows booked before `SavingsInput.rowsFrom`, its whole earlier history; read only by
   * the consistency check, which checks every upload (AC4b). Absent is none. */
  earlierRows?: readonly StatementRowInput[];
  /** The `booking_date` of the account's oldest row over its whole history; `null` when it has none
   * (§4.1 „No data”). */
  oldestBookingDate: string | null;
}

/** Everything `buildSavings` needs. */
export interface SavingsInput {
  /** Today in Europe/Warsaw, `YYYY-MM-DD` (`_shared/calendar.ts` `warsawDate`). No clock here. */
  today: string;
  /** The months to compute, oldest first, the last one at most today's month. */
  months: readonly string[];
  /** The first `booking_date` the statement rows cover; at most `savingsRowsFrom(months)`. */
  rowsFrom: string;
  manualItems: readonly ManualItemInput[];
  statementAccounts: readonly StatementAccountInput[];
  /** The ids of the category „Oszczędności - odsetki” (`interestCategoryIds`). */
  interestCategoryIds: ReadonlySet<string>;
}
