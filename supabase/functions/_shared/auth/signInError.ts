/**
 * The message a sign-in screen shows when GoTrue refuses a call (card #62; review
 * `.ai/review/code-review-2026-10-03.md` S2). Before this, every refusal read as a wrong password
 * or a wrong code, including a rate limit and a server failure.
 *
 * The input is the two fields every GoTrue error carries, as the installed `@supabase/auth-js`
 * (2.117.2) defines them in `node_modules/@supabase/auth-js/src/lib/errors.ts`, class `AuthError`:
 *   - `status: number | undefined` — the HTTP status;
 *   - `code: ErrorCode | (string & {}) | undefined` — `ErrorCode` is the union in
 *     `node_modules/@supabase/auth-js/src/lib/error-codes.ts`.
 * How the client fills them, `node_modules/@supabase/auth-js/src/lib/fetch.ts`:
 *   - a fetch that threw (network, abort) → `AuthRetryableFetchError` with status `0`, no code
 *     (`_request`, and `handleError` for anything that is not a response);
 *   - status 500–504 or 520–530 → `AuthRetryableFetchError` with that status, no code
 *     (`handleError`, `NETWORK_ERROR_CODES`);
 *   - a non-5xx body that is not JSON → `AuthUnknownError`, status `undefined`, no code;
 *   - anything else → `AuthApiError` with the status and the body's `code` / `error_code`.
 *
 * The mapping (card #62, AC1):
 *   - status 429, or a code naming a rate limit (`over_request_rate_limit`,
 *     `over_email_send_rate_limit`, `over_sms_send_rate_limit` — every `ErrorCode` that does) →
 *     `RATE_LIMITED`;
 *   - status 500–599, or no status at all (`undefined` or `0`) → `UNAVAILABLE`;
 *   - anything else → the screen's own refusal message, passed in and returned unchanged.
 *
 * Neither new message says anything about the account: GoTrue's rate limit and its outages are
 * the same whether the e-mail exists or not, and the text names neither (AC3).
 *
 * Dependency-free with no I/O (AGENTS.md, "Domain logic goes in supabase/functions/_shared/").
 */

export const RATE_LIMITED = "Zbyt wiele prób. Spróbuj ponownie za kilka minut.";
export const UNAVAILABLE = "Logowanie chwilowo nie działa. Spróbuj ponownie za chwilę.";

/** The part of a GoTrue `AuthError` this reads. */
export type AuthErrorLike = {
  status?: number | undefined;
  code?: string | undefined;
};

const RATE_LIMIT_CODES: ReadonlySet<string> = new Set([
  "over_request_rate_limit",
  "over_email_send_rate_limit",
  "over_sms_send_rate_limit",
]);

/**
 * The message for a refused sign-in call. `refused` is what the screen shows for a wrong password
 * or a wrong code; it is returned for every error that is neither a rate limit nor an outage.
 */
export function signInErrorMessage(error: AuthErrorLike, refused: string): string {
  const { status, code } = error;
  if (status === 429 || (code !== undefined && RATE_LIMIT_CODES.has(code))) return RATE_LIMITED;
  if (status === undefined || status === 0 || (status >= 500 && status <= 599)) return UNAVAILABLE;
  return refused;
}
