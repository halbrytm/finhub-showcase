/**
 * Parses the redirect URL the owner pastes back into the bootstrap script
 * after logging in and approving access at the bank (§7.0).
 *
 * Enable Banking does not always answer a refusal as an HTTP error: on
 * 2026-09-16, Orbita refused a 180-day consent with `error=invalid_request`
 * as a query parameter on an otherwise successful redirect, on a call that
 * succeeded at 90 days (docs/decisions.md, 2026-09-16, "Advertised consent
 * validity is not a promise"). So `error` is checked before `code` (decision
 * D-E for spec step 1.2, AC43) — a refusal is a shape of the redirect, not
 * an exception path bolted on afterwards.
 */

export type ParsedRedirect =
  | { ok: true; code: string; state: string | null }
  /** The bank refused on the redirect itself. `error` is the query parameter's exact value (AC43). */
  | { ok: false; reason: "bank_error"; error: string; state: string | null }
  /** What was pasted is not a URL at all — most likely a mis-paste. */
  | { ok: false; reason: "not_a_url"; input: string }
  /** A URL with neither `error` nor `code` — also most likely a mis-paste. */
  | { ok: false; reason: "missing_code"; state: string | null };

export function parseRedirectUrl(rawUrl: string): ParsedRedirect {
  const trimmed = rawUrl.trim();

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return { ok: false, reason: "not_a_url", input: trimmed };
  }

  const state = url.searchParams.get("state");

  // Checked first, deliberately (D-E): a refusal arrives as this parameter,
  // not as an HTTP error, so it must never be mistaken for "no code yet".
  const error = url.searchParams.get("error");
  if (error !== null) {
    return { ok: false, reason: "bank_error", error, state };
  }

  const code = url.searchParams.get("code");
  // An empty `code=` is as unusable as an absent one: a pasted redirect that
  // carries no code must be refused locally, not sent to the session endpoint.
  if (code === null || code === "") {
    return { ok: false, reason: "missing_code", state };
  }

  return { ok: true, code, state };
}
