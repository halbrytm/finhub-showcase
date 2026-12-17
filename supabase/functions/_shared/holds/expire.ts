/**
 * The pure expiry-selection rule of
 * .ai/specs/2026-09-29-job5-see-it-at-once.md, step 1.3 ("The matcher and
 * the expiry selection, pure"). Satisfies AC6, and AC7 as a rule this
 * function itself enforces rather than one left to whether its caller
 * remembers to skip it.
 *
 * Dependency-free with no I/O and no clock: `date_from` (the 30-day fetch
 * window's start) is computed by step 1.4's caller (§4.1: "the hold chain
 * passes `HOLD` with `date_from` = 30 days before today"), not here.
 */

/** One of an account's currently `pending` holds — never a `paired` or
 * already-`expired` one; the caller queries `hold_state = 'pending'` before
 * calling this. Field names match the new columns §6 defines on
 * `public.transactions` (`hold_state`, plus the existing `entry_reference`
 * and `transaction_date_resolved`). */
export interface PendingHold {
  /** `transactions.id`. */
  id: string;
  /** `transactions.entry_reference` — R03's dedup key, and what "missing
   * from the fetch" (§4.1 "Expire") is measured against: a hold keeps its
   * `entry_reference` across a page it is re-sent on (AC2), so comparing by
   * it, not by `id`, is what lets a later page confirm the same hold is
   * still there. */
  entryReference: string;
  /** A hold's resolved date, i.e. `transaction_date_resolved` (see
   * `./match.ts`'s `HoldCandidate` for why this equals `transaction_date`
   * for a `HOLD` row). Compared against the fetch's `date_from`: a hold dated before it
   * is older than the 89-day floor and is expired outright (#54). */
  transactionDateResolved: string;
}

/**
 * What happened when this account's hold chain ran this sync (§4.1 "A
 * hold-chain failure is isolated"). `"completed"` carries exactly what
 * AC6/§4.1 "Expire" need to decide what is missing: the entry references the
 * fetch actually returned, and the 30-day window's start it was fetched
 * with. Anything else — a 429 (which already ends the whole connection's run
 * per AC18 before this could be called), or any other failure (AC7) — is
 * `"failed"`, and carries nothing, because AC7 is explicit that nothing may
 * be expired from it.
 */
export type HoldFetchOutcome =
  | {
      kind: "completed";
      /** Every `entry_reference` the hold fetch returned for this account,
       * across every page of the run's hold chain. */
      fetchedEntryReferences: ReadonlySet<string>;
      /** The hold chain's `date_from` for this run (§4.1: "30 days before
       * today"), as an ISO date. A `date`/`date` comparison, so a hold
       * dated exactly on it counts as inside the fetched window. */
      windowStart: string;
    }
  | { kind: "failed" };

/**
 * AC6 / §4.1 "Expire": which of `pendingHolds` should become `expired`.
 *
 * AC7, enforced here rather than merely documented: when `outcome.kind` is
 * not `"completed"`, this returns `[]` unconditionally — no hold of the
 * account is ever selected from a fetch that did not complete, whatever
 * `pendingHolds` holds. The caller still runs pairing against the stored
 * holds either way (§4.1: "Pairing still runs when the hold fetch failed");
 * that is `./match.ts`'s job, not this one's, and this function's empty
 * result never blocks it.
 *
 * When the fetch did complete, a hold is selected when either holds:
 *   - its `entryReference` is absent from `fetchedEntryReferences` —
 *     "missing from the fetch" (the fetch's `date_from` was widened to the
 *     oldest pending hold, so it could have reported it);
 *   - it is dated before `windowStart` — only possible for a hold older than
 *     the 89-day floor of `holdFetchDateFromFor` (`./window.ts`), which no
 *     card authorisation outlives (#54).
 *
 * Every hold not selected is left `pending`, unchanged — this function
 * reports what to expire, it does not itself write `hold_state`.
 */
export function selectHoldsToExpire(
  pendingHolds: readonly PendingHold[],
  outcome: HoldFetchOutcome,
): PendingHold[] {
  if (outcome.kind !== "completed") return []; // AC7
  const { fetchedEntryReferences, windowStart } = outcome;
  // #54: the caller widens the fetch's `date_from` down to the oldest pending
  // hold (never past 89 days, `holdFetchDateFromFor`), so absence from the
  // fetch proves expiry for every hold inside the window. A hold dated before
  // `windowStart` can only be older than that 89-day floor: no card
  // authorisation lives that long, so it is expired outright.
  return pendingHolds.filter(
    (hold) =>
      hold.transactionDateResolved < windowStart ||
      !fetchedEntryReferences.has(hold.entryReference),
  );
}
