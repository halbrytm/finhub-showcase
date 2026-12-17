/**
 * The requested consent length is per bank (§7.2) and is never negotiable by
 * retrying at a different value: on 2026-09-16, Orbita refused 180 days and
 * accepted 90 on an otherwise identical call, even though `GET /aspsps`
 * advertises 180 for both banks (docs/decisions.md, 2026-09-16, "Advertised
 * consent validity is not a promise"). The bootstrap script therefore never
 * takes the requested length from a command-line flag — there would be
 * nothing legitimate to retry with (decision D-E for spec step 1.2, AC43).
 *
 * Orbita: 180 refused (2026-09-16), 150 granted on 2026-12-04 at the owner's
 * request (one deliberate trial, `access.valid_until` 2027-05-03) — the value
 * still changes only here, never from a flag.
 *
 * Orbita's entry is carried here even though this step bootstraps Lazur
 * end to end and does not run Orbita: the table in §7.2 is the table.
 */

export interface BankConsentConfig {
  /** Sent as `aspsp.name` in `POST /auth`. */
  name: string;
  /** Sent as `aspsp.country` in `POST /auth`. */
  country: string;
  /** Requested `access.valid_until` length, in days (§7.2). */
  requestedDays: number;
}

export const SUPPORTED_BANKS: Readonly<Record<string, BankConsentConfig>> = {
  Lazur: { name: "Lazur", country: "PL", requestedDays: 180 },
  Orbita: { name: "Orbita", country: "PL", requestedDays: 150 },
  // Iskra spec §4.1: advertised 180 days, untested (docs/bank-behaviour.md § Iskra Bank).
  "Iskra Bank": { name: "Iskra Bank", country: "PL", requestedDays: 180 },
};

/**
 * Iskra spec §4.2 and §7 (AC2): the `date_from` a connection's first run asks
 * for, per bank, instead of the default window in `window.ts`. Keyed by
 * `bank_connections.institution_name`, which is `SUPPORTED_BANKS[...].name`.
 * Iskra starts at 2026-01-01 because pairing starts there
 * (`_shared/pairs/match.ts`) and 2025 rows could not pair; a bank without an
 * entry (Lazur, Orbita) keeps the default.
 */
export const FIRST_RUN_DATE_FROM: Readonly<Record<string, string>> = {
  "Iskra Bank": "2026-01-01",
};

/** Looks up a bank's `POST /auth` target and its requested consent length. Throws on an unknown name. */
export function bankConsentConfig(bankName: string): BankConsentConfig {
  const config = SUPPORTED_BANKS[bankName];
  if (!config) {
    const known = Object.keys(SUPPORTED_BANKS).join(", ");
    throw new Error(`Unknown bank "${bankName}". Known banks: ${known}.`);
  }
  return config;
}

/**
 * Step 4.2, AC17 (first half): a connection's consent is expired once `now`
 * has reached or passed the instant the bank actually granted
 * (`bank_connections.consent_valid_until`, AC36) — not the advertised
 * maximum, and not a locally recomputed "requested + N days" value. Pure
 * and clock-injected, matching `window.ts`'s own pattern (AGENTS.md, "Domain
 * logic ... no I/O"): `now` is always the run's own injected clock, never
 * `Date.now()`.
 *
 * "At or before" (`<=`), not strictly before: the instant of expiry itself
 * no longer grants access, so a run starting at exactly that instant treats
 * the connection as already expired rather than as having one more moment
 * to spare.
 *
 * §4's second clause — "or was rejected by the bank" — is not detected here:
 * this function is only the date check, and `runSync` never writes
 * `status = 'expired'` for anything else. A bank-side refusal is recognised
 * by `isExpiredSessionResponse` (`expiredSession.ts`): HTTP 401 with the body
 * `error` exactly `"EXPIRED_SESSION"`, observed from Lazur on 2026-12-03
 * (`docs/bank-behaviour.md` § Access). That is a different outcome from this
 * one — `runSync` marks the connection `rejected` through
 * `markConnectionRejected`, not `expired`. Any other 401 is still an ordinary
 * per-connection failure: it is equally explained by our own application
 * credentials being wrong.
 */
export function isConsentExpired(consentValidUntil: Date, now: Date): boolean {
  return consentValidUntil.getTime() <= now.getTime();
}

/**
 * Formats the requested `access.valid_until` instant the same way the spike
 * does (`spike/eb/eb.py:581-583`): `%Y-%m-%dT%H:%M:%SZ` — ISO 8601 UTC
 * without fractional seconds.
 */
export function requestedValidUntil(now: Date, requestedDays: number): string {
  const until = new Date(now.getTime() + requestedDays * 24 * 60 * 60 * 1000);
  return until.toISOString().replace(/\.\d{3}Z$/, "Z");
}
