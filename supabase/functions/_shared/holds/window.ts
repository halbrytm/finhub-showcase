/**
 * The date windows of job 5 step 1.4's hold sync
 * (.ai/specs/2026-09-29-job5-see-it-at-once.md §4.1), computed from the run's
 * instant. Pure and clock-injected like `../eb/window.ts`, whose way of
 * turning an instant into a `YYYY-MM-DD` it follows exactly (UTC date of the
 * shifted instant): `now` is a parameter, never `Date.now()`.
 *
 * Dependency-free with no I/O. `supabase/functions/_shared/eb/syncRun.ts`
 * hands these dates to the ports that read the pairing pools; the matcher
 * (`./match.ts`) and the expiry rule (`./expire.ts`) never see a clock.
 */

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** §4.1 "The hold chain": `date_from` is 30 days before today. */
export const HOLD_FETCH_WINDOW_DAYS = 30;

/** §4.1 / S7 / AC3: a booked row is a pairing target when `transactions.
 * inserted_at` is within the last 3 days of the run's instant, and a hold
 * pairs to a booking 0-3 days after its purchase (the matcher's own window,
 * `./match.ts`). The booking date plays no part in eligibility. */
export const PAIRING_LOOKBACK_DAYS = 3;

/**
 * How recently a hold must have been purchased, when it is already `expired`,
 * to still be a pairing candidate (§4.1 "holds ... `expired` within the last
 * 3 days"; S10).
 *
 * `transactions` has no `expired_at` column and none is added, so "expired
 * within the last 3 days" is read through the purchase date instead: 7 days.
 * Why 7: a booked row is eligible when inserted within 3 days; a hold pairs to
 * a booking 0-3 days after its purchase; so the purchase of a hold that can
 * still pair is at most 3 + 3 = 6 days old; one day of margin is added for a
 * run that lands across midnight.
 */
export const EXPIRED_HOLD_CANDIDATE_DAYS = 7;

function dayOf(now: Date, daysBack: number): string {
  return new Date(now.getTime() - daysBack * MS_PER_DAY).toISOString().slice(0, 10);
}

/** The hold chain's `date_from` for this run. */
export function holdFetchDateFrom(now: Date): string {
  return dayOf(now, HOLD_FETCH_WINDOW_DAYS);
}

/** PSD2's history limit for an access without the user present is 90 days;
 * the hold fetch never reaches further back than this many days. */
export const HOLD_FETCH_MAX_DAYS = 89;

/**
 * The hold chain's `date_from` for one account (B3, #54): the earlier of 30
 * days ago and the oldest pending hold of that account, but never earlier
 * than `HOLD_FETCH_MAX_DAYS` ago. Absence from this wider fetch proves a
 * hold expired (AC6); a pending hold dated before the returned date can only
 * be older than the floor, and `./expire.ts` expires it outright.
 * `pendingHoldDates` are `YYYY-MM-DD` dates (`transaction_date_resolved`).
 */
export function holdFetchDateFromFor(now: Date, pendingHoldDates: readonly string[]): string {
  const floor = dayOf(now, HOLD_FETCH_MAX_DAYS);
  let from = holdFetchDateFrom(now);
  for (const date of pendingHoldDates) if (date < from) from = date;
  return from < floor ? floor : from;
}

/** The dates the pairing pools of one account are read with (all inclusive
 * lower bounds, `YYYY-MM-DD`). */
export interface HoldPairingWindows {
  /** ISO instant, the run's instant minus 3 days. A booked row whose
   * `inserted_at` is at or after this is `eligibleForPairing` (AC3). */
  eligibleInsertedFrom: string;
  /** Unpaired booked rows dated on or after this form the uniqueness pool:
   * the oldest hold the fetch can still report, plus the 3-day pairing
   * window. */
  bookedPoolFrom: string;
  /** An `expired` hold purchased on or after this is a candidate. */
  expiredHoldsFrom: string;
  /** Paired holds dated on or after this are read to learn which booked rows
   * some hold already points to: a hold dated before this cannot point to a
   * booked row of the pool above. */
  pairedHoldsFrom: string;
}

export function holdPairingWindows(now: Date): HoldPairingWindows {
  return {
    eligibleInsertedFrom: new Date(now.getTime() - PAIRING_LOOKBACK_DAYS * MS_PER_DAY).toISOString(),
    bookedPoolFrom: dayOf(now, HOLD_FETCH_WINDOW_DAYS + PAIRING_LOOKBACK_DAYS),
    expiredHoldsFrom: dayOf(now, EXPIRED_HOLD_CANDIDATE_DAYS),
    pairedHoldsFrom: dayOf(now, HOLD_FETCH_WINDOW_DAYS + 2 * PAIRING_LOOKBACK_DAYS),
  };
}

/**
 * The `entry_reference` of every `HOLD` entry on one hold page body: what
 * `./expire.ts` measures "missing from the fetch" against. Only entries whose
 * `status` is `HOLD` count, so a row of another status the bank mixed into
 * the page never keeps a pending hold alive. A body that is not a page (the
 * `{ raw_text }` wrapper, a missing key) has none.
 */
export function holdEntryReferences(page: unknown): string[] {
  if (typeof page !== "object" || page === null) return [];
  const transactions = (page as Record<string, unknown>)["transactions"];
  if (!Array.isArray(transactions)) return [];
  const references: string[] = [];
  for (const entry of transactions) {
    if (typeof entry !== "object" || entry === null) continue;
    const row = entry as Record<string, unknown>;
    const reference = row["entry_reference"];
    if (row["status"] === "HOLD" && typeof reference === "string" && reference.length > 0) {
      references.push(reference);
    }
  }
  return references;
}
