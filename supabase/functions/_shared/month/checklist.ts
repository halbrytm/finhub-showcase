/**
 * The Miesiąc screen's closing checklist, as pure rules (step 4.2 of
 * .ai/specs/2026-09-29-job1-close-the-month.md, §4.7 "Miesiąc", carved out by /cto so the screen
 * step only wires this up to data and to the RPC that actually closes or unlocks a month).
 *
 * Four things live here:
 *   1. `monthKind` — what a month is relative to `now`, in Europe/Warsaw: `current`, `past-open`,
 *      `past-closed` or `future`.
 *   2. `isBankDataComplete` — AC31's "Dane z banków do {last day}" item.
 *   3. `isUncategorisedComplete` — the "{N} transakcji bez kategorii" item.
 *   4. `closingEligibility` — AC35 (whether the month may be closed at all) and, when it may,
 *      AC33/AC34 (close at once, or the list of what is missing for the confirmation sheet).
 *
 * Dependency-free with no I/O (AGENTS.md, "Domain logic goes in supabase/functions/_shared/").
 * There is no clock: `now` is an input everywhere a current instant matters. This file returns
 * data, not Polish sentences — the screen renders "Dane z banków do {last day}" and
 * "{N} transakcji bez kategorii" (§4.7) by filling in `{last day}` and `{N}` itself; the two
 * spec-fixed strings are cited here and in the screen step, not duplicated as literals in this
 * file's logic.
 *
 * Reused, not reimplemented (AGENTS.md → Reuse; brief for this step):
 *   - `newestConnectionPerInstitution` (`../health/freshness.ts`), for AC31's "for every
 *     institution, its newest connection" — the same rule job 3's health card uses (that spec's
 *     AC14). An institution's older `expired`/`rejected` connection, left behind by a consent
 *     renewal, is therefore never looked at here either (AC31's own words: "amended 2026-09-30,
 *     review of job 3").
 *   - `currentMonthKey`, `monthRange` (`../calendar.ts`), for "the current month" and "the end of
 *     that month" in Europe/Warsaw.
 *   - `toMillis` (`../health/time.ts`), for comparing a `timestamptz` string or a `Date` as an
 *     instant, exactly as the health rules do.
 *
 * **Readings applied where the spec is silent, named here so they can be changed in one place
 * (as `_shared/month/summary.ts` does for §6.5):**
 *
 *   - **"The end of that month", exactly.** AC31 compares a sync instant against "the end of that
 *     month plus 2 days". "The end of the month" is read as the instant time turns over into the
 *     next month: Europe/Warsaw midnight at the start of the month's first day of the *next*
 *     month — the same calendar date `monthRange(month).toExclusive` already names. `30 września
 *     23:59:59.999` and `1 października 00:00:00.000` are the same instant up to a millisecond
 *     that AC31's "later than" comparison cannot see, so this is not a second choice hiding
 *     inside the first.
 *   - **"Plus 2 days" is 48 elapsed real hours**, not two more Warsaw calendar dates. Every
 *     elapsed-time rule in `_shared/health/freshness.ts` (the 13-hour staleness window) reads a
 *     duration as real time, not calendar days, and the booking lag is the same kind of
 *     quantity — how long a bank takes to post a transaction, not a calendar concept. The two
 *     readings differ by at most the one hour a Warsaw clock change moves, once or twice a year;
 *     `BOOKING_LAG_MS` is the one constant to change if the owner means calendar days instead.
 *   - **"At least one bank connection exists" is read literally**, over every connection (any
 *     status, any institution), not just the ones `newestConnectionPerInstitution` keeps. A
 *     household that has never connected a bank has an empty `connections` array, and "for every
 *     institution" is vacuously true over an empty set — AC31's own "at least one" guard is what
 *     stops that from reading as ✓.
 *   - **A month "may be closed at all" (AC35) is exactly `monthKind(...) === "past-open"`.** AC35
 *     names the current and a future month; `closed_months`' own second check (§6.2) names the
 *     same two. A month already closed is excluded here too ("never one already closed", this
 *     step's brief) because closing a `past-closed` month is not what the close button does — the
 *     screen offers "Odblokuj" for it instead (§4.7).
 */

import { APP_TIME_ZONE, currentMonthKey, isMonthKey, monthRange } from "../calendar.ts";
import { newestConnectionPerInstitution } from "../health/freshness.ts";
import { toMillis, type Timestamp } from "../health/time.ts";
import type { ConnectionStatus } from "../health/consentLevel.ts";
import { isUpToDate } from "../manual/balances.ts";
import { isUploadedAccountCovered } from "../sosna/uploads.ts";

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** AC31's booking lag, as elapsed real time. See the file header, "Plus 2 days is 48 elapsed real
 * hours". */
export const BOOKING_LAG_MS = 2 * MS_PER_DAY;

const WARSAW_CLOCK_FORMAT = new Intl.DateTimeFormat("en-CA", {
  timeZone: APP_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

/**
 * The Warsaw clock's reading at an instant, written as if it were UTC (ms since the epoch).
 * Mirrors `wallClockAsUtcMs` in `../schedule/sync.ts` line for line: that function is not
 * exported, and this step may only add files under `_shared/month/`, so the dozen lines below are
 * a deliberate duplicate rather than an import. If `../schedule/sync.ts` ever exports its version,
 * this one should be deleted in favour of it.
 */
function wallClockAsUtcMs(instantMs: number): number {
  const parts = WARSAW_CLOCK_FORMAT.formatToParts(new Date(instantMs));
  const part = (type: string): number => {
    const value = parts.find((entry) => entry.type === type)?.value;
    if (value === undefined) {
      throw new Error(`checklist: could not read the ${type} of the Warsaw clock`);
    }
    return Number(value);
  };
  return Date.UTC(
    part("year"),
    part("month") - 1,
    part("day"),
    part("hour") % 24,
    part("minute"),
    part("second"),
  );
}

/**
 * The instant at which the Warsaw clock reads `day` (a `YYYY-MM-DD`) at 00:00:00. Found by the
 * same fixed-point iteration as `instantOfWallClock` in `../schedule/sync.ts`: guess the instant,
 * measure the zone's offset there, move the guess by it, repeat until stable. Warsaw's clock
 * changes happen at 02:00/03:00, never at midnight, so a calendar midnight never falls in a
 * spring-forward gap and this always resolves.
 */
function warsawMidnightInstant(day: string): number {
  const wallAsUtcMs = Date.parse(`${day}T00:00:00.000Z`);
  let guess = wallAsUtcMs;
  for (let step = 0; step < 3; step += 1) {
    const next = wallAsUtcMs - (wallClockAsUtcMs(guess) - guess);
    if (next === guess) break;
    guess = next;
  }
  if (wallClockAsUtcMs(guess) !== wallAsUtcMs) {
    throw new Error(`checklist: Warsaw midnight of ${day} could not be resolved`);
  }
  return guess;
}

/**
 * The instant "the end of `month`" names (see the file header): Europe/Warsaw midnight at the
 * start of the next month.
 */
export function endOfMonthInstant(month: string): Date {
  const { toExclusive } = monthRange(month);
  return new Date(warsawMidnightInstant(toExclusive));
}

/** AC31's "the end of that month plus 2 days": `endOfMonthInstant` plus `BOOKING_LAG_MS`. */
export function bankDataFreshnessThreshold(month: string): Date {
  return new Date(endOfMonthInstant(month).getTime() + BOOKING_LAG_MS);
}

/** A `bank_connections` row, as far as AC31 reads it. A subset of `health/freshness.ts`'s
 * `ConnectionRecord`: AC31 needs no consent or error fields. */
export interface ChecklistConnection {
  /** `bank_connections.id`. */
  id: string;
  /** `bank_connections.institution_name`. */
  institutionName: string;
  /** When the connection was created (see `health/freshness.ts`'s own note: no column holds this
   * yet as of job 3; the caller supplies it). */
  createdAt: Timestamp;
  /** `bank_connections.status`. */
  status: ConnectionStatus;
  /** `bank_connections.last_successful_sync_at`; `null` when it never synced. */
  lastSuccessfulSyncAt: Timestamp | null;
}

/**
 * AC31: ✓ only when at least one bank connection exists and, for every institution, its newest
 * connection (`newestConnectionPerInstitution`) is `active` and its last successful sync is
 * strictly later than `bankDataFreshnessThreshold(month)`. "Strictly later than": a sync landing
 * exactly on the threshold is not enough yet, the same strictness `health/freshness.ts` uses for
 * its own 13-hour window.
 */
export function isBankDataComplete(input: {
  connections: readonly ChecklistConnection[];
  month: string;
}): boolean {
  if (input.connections.length === 0) return false;
  const thresholdMs = bankDataFreshnessThreshold(input.month).getTime();
  return newestConnectionPerInstitution(input.connections).every((connection) => {
    if (connection.status !== "active") return false;
    if (connection.lastSuccessfulSyncAt === null) return false;
    return (
      toMillis(connection.lastSuccessfulSyncAt, `lastSuccessfulSyncAt of connection ${connection.id}`) >
      thresholdMs
    );
  });
}

/**
 * The checklist's other item, "{N} transakcji bez kategorii" (§4.7): ✓ only when none are left.
 * `n` is the count of the month's bank transactions with no category; which rows count towards it
 * (the resolved-date and household filters of §4.3) is decided by the caller — this function adds
 * no filter of its own, it only reads the number.
 */
export function isUncategorisedComplete(n: number): boolean {
  if (!Number.isInteger(n) || n < 0) {
    throw new Error(`checklist: an uncategorised count is a non-negative integer, got ${n}`);
  }
  return n === 0;
}

/** The month's kind relative to `now`, in Europe/Warsaw. */
export type MonthKind = "current" | "past-open" | "past-closed" | "future";

/**
 * `monthKind`: `current` when `month` is the Warsaw month containing `now`; `future` when it is
 * later than that; otherwise a past month, split by `closed` — whether a `closed_months` row
 * exists for it (§6.2). This function does no I/O: the caller has already looked that row up.
 */
export function monthKind(input: { month: string; now: Date; closed: boolean }): MonthKind {
  if (!isMonthKey(input.month)) {
    throw new Error(`checklist: not a month key: ${input.month}`);
  }
  const current = currentMonthKey(input.now);
  if (input.month === current) return "current";
  if (input.month > current) return "future";
  return input.closed ? "past-closed" : "past-open";
}

/** One checklist item's identity, so the screen can pick its own Polish label and order (§4.7
 * fixes the order as bank data, then uncategorised; `checklistItems` returns them in that order,
 * but the key — not the array position — is what a caller should match on). */
export type ChecklistItemKey = "bank-data" | "uncategorised";

export interface ChecklistItem {
  key: ChecklistItemKey;
  complete: boolean;
}

/** The two checklist items of §4.7, in the order the frame draws them: "Dane z banków do
 * {last day}" (AC31), then "{N} transakcji bez kategorii". */
export function checklistItems(input: {
  bankDataComplete: boolean;
  uncategorisedCount: number;
}): ChecklistItem[] {
  return [
    { key: "bank-data", complete: input.bankDataComplete },
    { key: "uncategorised", complete: isUncategorisedComplete(input.uncategorisedCount) },
  ];
}

/**
 * Whether a month may be closed at all, and if so what closing it does next. `mayClose` is
 * `false` for every `MonthKind` except `past-open` (AC35: never the current or a future month;
 * never one already closed — see the file header). When it may be closed: every item ✓ closes it
 * at once with no confirmation (AC33, `closeAtOnce: true`); any item ✗ instead returns the
 * missing items' keys, in checklist order, for AC34's confirmation sheet ("Zamknij mimo to" /
 * "Anuluj").
 */
export type ClosingEligibility =
  | { mayClose: false }
  | { mayClose: true; closeAtOnce: true; missing: [] }
  | { mayClose: true; closeAtOnce: false; missing: ChecklistItemKey[] };

export function closingEligibility(input: {
  kind: MonthKind;
  items: readonly ChecklistItem[];
}): ClosingEligibility {
  if (input.kind !== "past-open") return { mayClose: false };
  const missing = input.items.filter((item) => !item.complete).map((item) => item.key);
  return missing.length === 0
    ? { mayClose: true, closeAtOnce: true, missing: [] }
    : { mayClose: true, closeAtOnce: false, missing };
}

// ---------------------------------------------------------------------------------------------
// The whole closing checklist (#150 P4 round 2, /cto 2026-10-25)
// ---------------------------------------------------------------------------------------------
//
// The two items above were job 1's. Later specs added four more to the Miesiąc screen, written in
// `src/lib/miesiac/view.ts` until #150 P4 needed the same list in the scheduled checks (push spec
// AC17: „gotowy do zamknięcia” must mean what Miesiąc's checklist means). Their rules now live here,
// and both the screen (`buildChecklist`, which words them) and `notify-checks` (`decide.ts`,
// `decideMonthReady`) call `monthChecklist`:
//   3. job 5 AC15: the month's card holds still pending — ✓ when there are none;
//   4. manual-balances spec §4.4, AC19: every active manual item has a „Stan na” on or after the
//      month's last day (`isUpToDate`, `_shared/manual/balances.ts`) — ✓ when none is stale;
//   5. sosna spec §4.6, AC37: one item per uploaded account with uploads, ✓ when its „dane do”
//      reaches the month's last day or its latest upload came after it (#200,
//      `isUploadedAccountCovered`);
//   6. sosna spec AC36: the month's own-transfer gaps — ✓ when there are none.
// Order: bank data, uncategorised, pending holds, manual balances, one per uploaded account (in the
// order given), gaps — the order the screen has always drawn.

/** Every key the closing checklist has. */
export type MonthChecklistItemKey = ChecklistItemKey | "pending-holds" | "manual-stale" | "gaps" | "upload-data";

/** An active manual item with its newest „Stan na” (`null` when it has no entry). */
export interface ChecklistManualItem {
  name: string;
  latestAsOf: string | null;
}

/**
 * An uploaded account with at least one upload: its name, its „dane do” (`dataThroughOf`) and the
 * time of its latest upload (#200, `isUploadedAccountCovered`; absent or `null` when the reader cannot see it).
 */
export interface ChecklistUploadedAccount {
  name: string;
  dataThrough: string;
  lastUploadedAt?: string | null;
}

/** One checklist item: whether it is ✓, and what its wording needs. */
export type MonthChecklistEntry =
  | { key: "bank-data"; complete: boolean }
  | { key: "uncategorised"; complete: boolean; count: number }
  | { key: "pending-holds"; complete: boolean; count: number }
  | { key: "manual-stale"; complete: boolean; staleNames: string[] }
  | { key: "upload-data"; complete: boolean; name: string; dataThrough: string }
  | { key: "gaps"; complete: boolean; count: number };

/** `YYYY-MM-DD` of the month's last day (UTC arithmetic on the three numbers: no zone moves it). */
export function monthLastDay(month: string): string {
  if (!isMonthKey(month)) throw new Error(`checklist: not a month key: ${month}`);
  const year = Number(month.slice(0, 4));
  const index = Number(month.slice(5, 7));
  const day = new Date(Date.UTC(year, index, 0)).getUTCDate();
  return `${month}-${String(day).padStart(2, "0")}`;
}

function nonNegativeCount(n: number, what: string): number {
  if (!Number.isInteger(n) || n < 0) {
    throw new Error(`checklist: ${what} is a non-negative integer, got ${n}`);
  }
  return n;
}

/**
 * Every item of the month's closing checklist, in the screen's order (see above). The counts are
 * the caller's, each taken over the month's listed rows: `uncategorisedCount` (`isUncategorised`),
 * `pendingHoldCount` (rows with `hold_state = 'pending'`), `gapCount` (rows among the gap ids).
 */
export function monthChecklist(input: {
  connections: readonly ChecklistConnection[];
  month: string;
  uncategorisedCount: number;
  pendingHoldCount: number;
  manualItems: readonly ChecklistManualItem[];
  uploadedAccounts: readonly ChecklistUploadedAccount[];
  gapCount: number;
}): MonthChecklistEntry[] {
  const monthEnd = monthLastDay(input.month);
  const [bankData, uncategorised] = checklistItems({
    bankDataComplete: isBankDataComplete({ connections: input.connections, month: input.month }),
    uncategorisedCount: input.uncategorisedCount,
  });
  const pending = nonNegativeCount(input.pendingHoldCount, "a pending hold count");
  const gaps = nonNegativeCount(input.gapCount, "a gap count");
  const staleNames = input.manualItems.filter((item) => !isUpToDate(item.latestAsOf, monthEnd)).map((item) => item.name);
  return [
    { key: "bank-data", complete: bankData!.complete },
    { key: "uncategorised", complete: uncategorised!.complete, count: input.uncategorisedCount },
    { key: "pending-holds", complete: pending === 0, count: pending },
    { key: "manual-stale", complete: staleNames.length === 0, staleNames },
    ...input.uploadedAccounts.map((account) => ({
      key: "upload-data" as const,
      complete: isUploadedAccountCovered(account, monthEnd),
      name: account.name,
      dataThrough: account.dataThrough,
    })),
    { key: "gaps", complete: gaps === 0, count: gaps },
  ];
}
