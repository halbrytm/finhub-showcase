/**
 * The pure pairing rule of .ai/specs/2026-09-29-job5-see-it-at-once.md, step
 * 1.3 ("The matcher and the expiry selection, pure"; §7 Interfaces: "the
 * matcher (mutual uniqueness, the 3-day look-back)"). Satisfies AC3 and AC5.
 * AC10 is a property of calling this the same way on every run, not of
 * anything this file itself branches on — see the note on
 * `matchHoldsToBookedRows` below.
 *
 * Dependency-free with no I/O and no clock (AGENTS.md, "Domain logic goes in
 * supabase/functions/_shared/"): every date this file compares is one the
 * caller already read off a stored row. `supabase/functions/sync/` (step
 * 1.4, out of scope here) is the only caller: it queries the candidate rows,
 * calls this, and then calls `pair_hold(hold_id, booked_id)` (§6) for each
 * match it returns.
 *
 * §4.1 "Pair, then expire" hands this file three pools, and this file trusts
 * the caller to have scoped each one — it does not re-derive "last 3 days",
 * "pending", or "unpaired" from a clock or a `paired_with` column, because it
 * has neither:
 *   - `holds`: this account's holds that are `pending`, or `expired` within
 *     the last 3 days (bullet 3) — a hold that vanishes one run before its
 *     booked row appears must still be a candidate. Every hold given here
 *     already qualifies; the SQL that selects them is step 1.4's.
 *   - `booked`, entirely: every unpaired booked row of the account dated
 *     within reach of the window, used for §4.1 bullet 2's "uniqueness
 *     count" — a row can block a match without receiving one.
 *   - `booked[].eligibleForPairing`: true only for a row inserted within the
 *     last 3 days that no hold currently points to (bullet 1) — the actual
 *     "candidate booked rows" a pair may newly form onto. A row with this
 *     false still competes for uniqueness (see above) but is never returned
 *     as a match's `bookedId`.
 *
 * #101: a card hold pairs only with a card booking, never with a transfer.
 * §4.1's key (account, direction, currency, amount, 0–3 days) is not unique
 * enough: on production (2026-10-09) a card hold was paired with an incoming
 * transfer of the same amount, account and day, while its real card booking
 * arrived a day later as a separate row. Measured on Lazur
 * (docs/bank-behaviour.md, "That key is not unique enough"): every booked row
 * correctly paired with a hold had no `counterparty_number`; the wrong one,
 * and every other booked transfer on the hold accounts in those days, had
 * one. So a booked row that carries a `counterpartyNumber` is no candidate
 * of any hold at all (null, or blank after trimming, counts as absent — the
 * own-transfer SQL's `nullif(btrim(counterparty_number), '')`): it neither
 * receives a pair nor counts toward the mutual-uniqueness rule — a transfer
 * must not block a card pair either.
 *
 * #232: complete components of k >= 2 holds and k eligible booked rows also
 * pair when every row has the same non-blank merchant key. On production
 * (2026-11-06), two same-day, same-merchant, equal-amount card purchases had
 * two candidates on each side, so mutual uniqueness lost both holds' labels
 * and comments. Order these interchangeable twins by purchase/booking day,
 * then id, and pair corresponding rows. Every other ambiguous component
 * still pairs nothing; the candidate key and window above stay unchanged.
 */
import type { Direction } from "../money.ts";

const DAY_PATTERN = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

/** A day (`transactions.booking_date` / `transaction_date_resolved`, both
 * `date`, never a timestamp — AGENTS.md: "No time of day anywhere") as the
 * whole number of days since the Unix epoch, in UTC. Mirrors
 * `_shared/calendar.ts`'s `dayLabel`: UTC arithmetic on the three numbers a
 * `date` column actually holds, so no time zone can move a date-only value
 * by a day. */
function dayNumber(day: string): number {
  const match = DAY_PATTERN.exec(day);
  if (!match) throw new Error(`holds/match: not a date: ${day}`);
  const [, year, month, date] = match;
  return Date.UTC(Number(year), Number(month) - 1, Number(date)) / 86_400_000;
}

/** A booked row eligible to be considered by the matcher — never a `HOLD`
 * row itself. Field names and types match `public.transactions`
 * (`supabase/migrations/20260918210515_initial_schema.sql:78-107`); the
 * caller reads exactly these columns off rows already filtered to `status =
 * 'BOOK'`. */
export interface BookedCandidate {
  /** `transactions.id`. */
  id: string;
  accountId: string;
  direction: Direction;
  currency: string;
  /** `transactions.amount_minor` — unsigned; direction carries the sign
   * (AGENTS.md, Conventions). */
  amountMinor: number;
  /** `transactions.merchant_key` (nullable text). #232 requires the same
   * non-blank key throughout a twin component; irrelevant to a 1:1 pair. */
  merchantKey: string | null;
  /** `transactions.booking_date`, `not null` for a `BOOK` row (§6: "job 1's
   * `origin = 'bank'` rule requires `booking_date` only when `status =
   * 'BOOK'`"). The pairing key's window (§4.1) is measured against this
   * field, not `transaction_date_resolved`: the spec's own example is "the
   * hold dated 0–3 days before the booked row's booking_date". */
  bookingDate: string;
  /** `transactions.counterparty_number` (`text`, nullable; migration
   * 20261004140000_sosna_uploads.sql). #101: a row with one is a transfer,
   * not a card booking, and is never a hold's candidate — see the file
   * header. `null`, or a blank string after trimming, counts as absent and
   * qualifies (`hasCounterpartyNumber`). */
  counterpartyNumber: string | null;
  /** §4.1 bullet 1: true only for a row inserted within the last 3 days that
   * no hold currently points to. False for a row kept in `booked` only to
   * satisfy bullet 2's uniqueness count (it can still block a pair, but
   * never receives one). */
  eligibleForPairing: boolean;
}

/** A hold candidate for pairing — always `hold_state in ('pending',
 * 'expired')` per the caller's own scoping (see the file header); this
 * module does not re-check `hold_state` because it is not given it. */
export interface HoldCandidate {
  /** `transactions.id` of the `HOLD` row. */
  id: string;
  accountId: string;
  direction: Direction;
  currency: string;
  amountMinor: number;
  /** `transactions.merchant_key`; used only by #232's twin rule. */
  merchantKey: string | null;
  /** A hold's resolved date, i.e. its `transaction_date_resolved` — which
   * §4.1 says equals its `transaction_date` ("a hold's `booking_date` is
   * null, and its resolved date is its `transaction_date`") — the real
   * purchase date (docs/bank-behaviour.md, "Lazur `HOLD`: card holds,
   * available"). */
  transactionDateResolved: string;
}

/** One pairing the caller should apply via `pair_hold(hold_id, booked_id)`
 * (§6). */
export interface HoldMatch {
  holdId: string;
  bookedId: string;
}

/** #101: true when a booked row carries a counterparty number, i.e. is a
 * transfer. Null, or blank after trimming, is absence — consistent with the
 * own-transfer SQL's `nullif(btrim(counterparty_number), '')`
 * (20261004160000_own_transfer_pairs.sql) and with `_shared/pairs/match.ts`,
 * which also treats a whitespace-only number as none. */
function hasCounterpartyNumber(booked: BookedCandidate): boolean {
  return booked.counterpartyNumber !== null && booked.counterpartyNumber.trim().length > 0;
}

/** §4.1's key, before the date window: account, direction, currency and
 * amount must all agree — and (#101) the booked row must carry no
 * counterparty number (`hasCounterpartyNumber`), i.e. be a card booking
 * rather than a transfer. */
function sameKey(hold: HoldCandidate, booked: BookedCandidate): boolean {
  return (
    !hasCounterpartyNumber(booked) &&
    hold.accountId === booked.accountId &&
    hold.direction === booked.direction &&
    hold.currency === booked.currency &&
    hold.amountMinor === booked.amountMinor
  );
}

/** §4.1's window: "the hold dated 0–3 days before the booked row's
 * `booking_date`" — inclusive of both ends (the measured case, Lazur current
 * account, was booked exactly 1 day later; docs/bank-behaviour.md also
 * records same-day booking and up to a 2-day lag, so 0 and the 3-day
 * ceiling both have to be included, not just the single measured value). */
function withinWindow(hold: HoldCandidate, booked: BookedCandidate): boolean {
  const days = dayNumber(booked.bookingDate) - dayNumber(hold.transactionDateResolved);
  return days >= 0 && days <= 3;
}

/** A hold and a booked row that could pair: the key (which includes #101's
 * "no counterparty number") and the window. Both sides of the
 * mutual-uniqueness rule go through this, so a transfer is invisible to
 * either count. */
function isCandidatePair(hold: HoldCandidate, booked: BookedCandidate): boolean {
  return sameKey(hold, booked) && withinWindow(hold, booked);
}

/**
 * AC3 / AC5: every hold in `holds` that has exactly one candidate booked row
 * (by `sameKey` + `withinWindow`; a row with a non-blank `counterpartyNumber`
 * is never one, #101) among *all* of `booked`, where that same
 * booked row also has exactly one candidate hold among *all* of `holds` —
 * S7's "mutual uniqueness" — and where that booked row is
 * `eligibleForPairing`. #232 extends AC5 only for complete, equal-sized
 * components with at least two rows on each side, the same non-blank
 * merchant key on every row, and every booked row eligible. Components use
 * all candidate edges, including ineligible booked rows and mismatched
 * merchants, so neither can be filtered out to manufacture a match.
 *
 * AC10: this function holds no state between calls and reads no clock, so
 * calling it again on the next run — with `booked` and `holds` freshly
 * queried, and with a row this run already paired now absent from `booked`
 * because a hold's `paired_with` points to it — reproduces exactly the pairs
 * that are still outstanding. A crash between storing a booked row and
 * pairing it therefore needs no special repair path: the next run's own
 * query naturally includes that row again, as long as it is still within the
 * "last 3 days" scoping the caller applies before calling this (§4.1 bullet
 * 1) — which is where the "within 3 days" of AC10 itself comes from, not
 * from anything computed here.
 *
 * Visits components in `holds` order. Within a twin component, holds sort
 * by resolved purchase day then id, booked rows by booking day then id.
 * Single pairs retain `holds` order. A caller applies each with
 * `pair_hold(hold_id, booked_id)` (§6); this function does not call it and
 * does not mutate its arguments.
 */
export function matchHoldsToBookedRows(
  holds: readonly HoldCandidate[],
  booked: readonly BookedCandidate[],
): HoldMatch[] {
  const bookedByHold = new Map<HoldCandidate, BookedCandidate[]>();
  const holdsByBooked = new Map<BookedCandidate, HoldCandidate[]>();
  for (const hold of holds) {
    const candidates: BookedCandidate[] = [];
    for (const row of booked) {
      if (!isCandidatePair(hold, row)) continue;
      candidates.push(row);
      const competingHolds = holdsByBooked.get(row) ?? [];
      competingHolds.push(hold);
      holdsByBooked.set(row, competingHolds);
    }
    bookedByHold.set(hold, candidates);
  }

  const matches: HoldMatch[] = [];
  const visited = new Set<HoldCandidate>();
  for (const hold of holds) {
    if (visited.has(hold)) continue;
    visited.add(hold);
    const componentHolds = [hold];
    const componentBooked = new Set<BookedCandidate>();
    // Walk both directions before making any decision about the component.
    for (let index = 0; index < componentHolds.length; index += 1) {
      for (const row of bookedByHold.get(componentHolds[index]!) ?? []) {
        if (componentBooked.has(row)) continue;
        componentBooked.add(row);
        for (const candidate of holdsByBooked.get(row) ?? []) {
          if (visited.has(candidate)) continue;
          visited.add(candidate);
          componentHolds.push(candidate);
        }
      }
    }

    const rows = [...componentBooked];
    if (componentHolds.length === 1 && rows.length === 1) {
      // AC3 / AC5: the original mutual-uniqueness rule, without a merchant gate.
      if (rows[0]!.eligibleForPairing) {
        matches.push({ holdId: hold.id, bookedId: rows[0]!.id });
      }
      continue;
    }

    const count = componentHolds.length;
    if (count < 2 || rows.length !== count) continue;
    if (componentHolds.some((candidate) => bookedByHold.get(candidate)!.length !== count)) continue;
    const merchantKey = hold.merchantKey;
    if (merchantKey == null || merchantKey.trim().length === 0) continue;
    if (componentHolds.some((candidate) => candidate.merchantKey !== merchantKey)) continue;
    if (rows.some((row) => row.merchantKey !== merchantKey || !row.eligibleForPairing)) continue;

    componentHolds.sort((a, b) =>
      compare(a.transactionDateResolved, b.transactionDateResolved) || compare(a.id, b.id));
    rows.sort((a, b) => compare(a.bookingDate, b.bookingDate) || compare(a.id, b.id));
    for (let index = 0; index < count; index += 1) {
      matches.push({ holdId: componentHolds[index]!.id, bookedId: rows[index]!.id });
    }
  }
  return matches;
}

/** Lexical order for ISO dates and ids, independent of the runtime's locale. */
function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
