/**
 * The one Enable Banking endpoint step 1.4 calls, and how to read its
 * pagination signal.
 *
 * Job 5 step 1.4 (.ai/specs/2026-09-29-job5-see-it-at-once.md §4.1 "The hold
 * chain") calls that same endpoint a second time per Lazur account with
 * `transaction_status=HOLD`, and stores those pages under their own label,
 * `/accounts/{uid}/transactions/holds` (`holdTransactionsEndpoint` below), so
 * a stored hold page is told apart from a booked one while still being
 * recognised and attributed as a transactions page.
 *
 * Shape verified against `spike/eb/eb.py:816-843`: each request to
 * `GET /accounts/{uid}/transactions` sends `date_from`, and every request
 * after the first also sends `continuation_key`. The response carries
 * `continuation_key` at the top level of the body; the chain ends when a
 * response carries none.
 */

/** `endpoint` for raw_payloads and for a failure log (AC4, AC28, D1.4-E):
 * the path only, never a query string — `date_from` and `continuation_key`
 * are request parameters, not part of the endpoint identity. */
export function transactionsEndpoint(accountUid: string): string {
  return `/accounts/${accountUid}/transactions`;
}

/** Job 5 §4.1 "The hold chain": the `endpoint` label raw_payloads stores a
 * hold page under. A label, not a URL — the request itself goes to
 * `transactionsEndpoint`'s path with `transaction_status=HOLD` (a request
 * parameter, so, like `date_from`, never part of the label above). */
export function holdTransactionsEndpoint(accountUid: string): string {
  return `${transactionsEndpoint(accountUid)}/holds`;
}

/**
 * Reverses `transactionsEndpoint` and `holdTransactionsEndpoint`: recovers
 * the account uid a stored page's endpoint was built for. Step 1.5's normalisation wiring
 * (`supabase/functions/sync/index.ts`) uses this to find which internal
 * `accounts` row a page's transactions belong to, since a transactions
 * page's body carries no account identifier of its own — only the endpoint
 * it was fetched from does. Returns null for anything not in the exact
 * shape `transactionsEndpoint` or `holdTransactionsEndpoint` produces.
 */
export function accountUidFromTransactionsEndpoint(endpoint: string): string | null {
  const match = /^\/accounts\/([^/]+)\/transactions(?:\/holds)?$/.exec(endpoint);
  return match?.[1] ?? null;
}

/**
 * Step 4.4, AC61: true for any endpoint shaped like a transactions
 * endpoint (`/accounts/<anything>/transactions`) — broader on purpose than
 * `accountUidFromTransactionsEndpoint`'s own strict `[^/]+` group, so it
 * still says true for a malformed one whose account-uid segment itself
 * contains a slash (the one realistic way that function's own extraction
 * can fail on a genuine transactions page).
 *
 * `supabase/functions/sync/index.ts`'s `storeRawPayload` stores every 2xx
 * page through the same path regardless of which endpoint it came from —
 * balances included (`balancesEndpoint`, `./balances.ts`) — and calls
 * `normaliseAndUpsertPage` on all of them. AC61 is scoped to "a stored
 * *transactions* page"; this lets that function tell "this is a
 * transactions page whose account uid could not be resolved" (AC61
 * applies) apart from "this is not a transactions page at all" (a balances
 * page — nothing to normalise, nothing wrong, exactly as before this
 * step), both of which `accountUidFromTransactionsEndpoint` alone would
 * otherwise report identically as `null`.
 *
 * Job 5 §4.1: a hold page (`/accounts/<anything>/transactions/holds`) is a
 * transactions page too, under the same broad rule.
 */
export function isTransactionsEndpoint(endpoint: string): boolean {
  return (
    endpoint.startsWith("/accounts/") &&
    (endpoint.endsWith("/transactions") || endpoint.endsWith("/transactions/holds"))
  );
}

/** True for the label `holdTransactionsEndpoint` produces: a stored page
 * that came from the hold chain (job 5 §4.1), as opposed to a booked one. */
export function isHoldTransactionsEndpoint(endpoint: string): boolean {
  return endpoint.startsWith("/accounts/") && endpoint.endsWith("/transactions/holds");
}

/**
 * Reads the response body's continuation key. Absent, not a string, or an
 * empty string all mean "no next page" — never store an empty string as a
 * resume key (see pageChain.ts and D1.4-B: "storing an empty string ...
 * would be worse than storing nothing").
 */
export function parseContinuationKey(body: unknown): string | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const value = (body as Record<string, unknown>)["continuation_key"];
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** True for a real calendar date written `YYYY-MM-DD` — nothing looser. */
function isIsoCalendarDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/**
 * Lazur early stop (`docs/bank-behaviour.md`, "Lazur ignores `bookingDateFrom`
 * and pages newest → oldest"): true when the page has at least one entry and
 * EVERY entry in `body.transactions[]` has a `booking_date` strictly earlier
 * than `dateFrom` (both `YYYY-MM-DD`, compared as calendar dates).
 *
 * Deliberately conservative — false, i.e. keep paging, whenever there is any
 * doubt: no `transactions` array or an empty one, an entry that is not an
 * object, an entry whose `booking_date` is missing, null (a HOLD), not a
 * valid `YYYY-MM-DD` date, or on/after `dateFrom`, and an unparseable
 * `dateFrom`. "Wholly older", not "oldest row older": the page straddling
 * `dateFrom` does not stop a chain, so the page after it is the check that
 * the newest-to-oldest order still holds.
 */
export function isPageWhollyOlderThan(body: unknown, dateFrom: string): boolean {
  if (!isIsoCalendarDate(dateFrom)) return false;
  if (typeof body !== "object" || body === null || Array.isArray(body)) return false;
  const entries = (body as Record<string, unknown>)["transactions"];
  if (!Array.isArray(entries) || entries.length === 0) return false;
  for (const entry of entries) {
    if (typeof entry !== "object" || entry === null) return false;
    const bookingDate = (entry as Record<string, unknown>)["booking_date"];
    if (!isIsoCalendarDate(bookingDate)) return false;
    // Valid zero-padded ISO dates order the same as strings.
    if (bookingDate >= dateFrom) return false;
  }
  return true;
}
