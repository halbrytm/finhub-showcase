/**
 * Correction to D1.4-C, recorded in `.ai/review/1.4-caller-gate.md`
 * (2026-09-20): the original gate compared the caller's bearer token
 * against `SUPABASE_SERVICE_ROLE_KEY`. Measured against the real
 * production project, that check refuses everyone — the project injects
 * `SUPABASE_SERVICE_ROLE_KEY` as a new-format `sb_secret_…` value that the
 * gateway itself answers `401 Invalid API key` for, in every header it was
 * tried in, while `supabase projects api-keys` issues a different, legacy
 * JWT under the same name. No credential both passes the gateway and
 * satisfied the old check. The service-role comparison is removed
 * entirely, not kept as an alternative: a condition that can never pass on
 * production is not defence, it is confusion.
 *
 * Two independent gates now stand between the open internet and a
 * function that spends a regulated, four-a-day bank access:
 *
 *   1. The platform gate (`verify_jwt` in `supabase/config.toml`, D1.4-C's
 *      original layer, unchanged): the caller must present a key that
 *      belongs to this project. Not this module's concern.
 *   2. This module: the caller must present the exact value of
 *      `SYNC_TRIGGER_SECRET` — a secret invented for this deployment and
 *      set with `supabase secrets set`, never a Supabase-issued key of any
 *      format — in the `X-Finhub-Sync-Trigger` request header.
 *
 * Neither gate is tied to a Supabase key format, so a rotation or format
 * change on Supabase's side cannot silently stop the sync again, and a
 * defect in either gate does not open the endpoint on its own.
 */

/** The exact request header the caller must present `SYNC_TRIGGER_SECRET` in. */
export const SYNC_TRIGGER_HEADER = "X-Finhub-Sync-Trigger";

/** The exact environment variable name the function reads its own secret from. */
export const SYNC_TRIGGER_ENV_VAR = "SYNC_TRIGGER_SECRET";

export type SyncTriggerCheck = "authorized" | "refused" | "misconfigured";

/**
 * Decides whether a caller may run the sync, from the header it presented
 * and the secret this deployment was configured with.
 *
 * `"misconfigured"` — no secret configured (missing or empty). Fails
 * closed: every caller is refused. Kept distinct from `"refused"` so a
 * deployment whose secret was never set produces a response its operator
 * can tell apart from "your secret is wrong" without reading logs — see
 * `supabase/functions/sync/index.ts` for the HTTP status each maps to.
 * An empty presented header can never satisfy this: `"misconfigured"` is
 * decided before the header is even read, so an unset secret is never
 * reachable by presenting an equally "empty" header.
 *
 * `"refused"` — a secret is configured but the header is missing, empty,
 * or does not match it.
 *
 * `"authorized"` — the header's value equals the configured secret,
 * compared in constant time (see `constantTimeEquals` below).
 */
export function checkSyncTrigger(
  headerValue: string | null,
  configuredSecret: string | null | undefined,
): SyncTriggerCheck {
  if (!configuredSecret || configuredSecret.length === 0) return "misconfigured";
  if (!headerValue || headerValue.length === 0) return "refused";
  return constantTimeEquals(headerValue, configuredSecret) ? "authorized" : "refused";
}

/**
 * Constant-time string equality: no early return once the lengths match,
 * so the running time does not depend on where (or whether) the strings
 * first differ. Dependency-free on purpose — no `node:crypto` import — so
 * it runs identically in Deno (the Edge Function) and Node (Vitest).
 */
function constantTimeEquals(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}
