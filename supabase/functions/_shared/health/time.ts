/**
 * Instants as the health rules read them (step 1.1 of
 * .ai/specs/2026-09-29-job3-trust-the-data.md).
 *
 * Every timestamp here arrives from Postgres through PostgREST as an ISO-8601 string
 * (`timestamptz`), or as a `Date` a caller already built. Both are accepted; both become
 * milliseconds since the epoch, so that an age is plain elapsed time. Elapsed time is what the
 * 13-hour rule means, and it is why summer and winter time cannot move it (spec §8): only the
 * *calendar* rules (consent days, in `consentLevel.ts`) read the Warsaw zone.
 *
 * Dependency-free with no I/O (AGENTS.md, "Domain logic goes in supabase/functions/_shared/").
 * There is no clock here: `now` is an input, and the caller passes the server's (spec §8, "Wrong
 * phone clock: ages from the server's `now()`").
 *
 * An instant that does not parse throws. The alternative is a comparison against `NaN`, which is
 * always false, and "never stale" is the one wrong answer this feature exists to prevent.
 */

/** An instant: what PostgREST returns for a `timestamptz`, or a `Date`. */
export type Timestamp = string | Date;

export const MS_PER_HOUR = 60 * 60 * 1000;

/** Milliseconds since the epoch. `what` names the value in the error if it is not an instant. */
export function toMillis(value: Timestamp, what: string): number {
  const ms = value instanceof Date ? value.getTime() : Date.parse(value);
  if (!Number.isFinite(ms)) {
    throw new Error(`health: ${what} is not a valid instant`);
  }
  return ms;
}
