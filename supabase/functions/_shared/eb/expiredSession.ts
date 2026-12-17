/**
 * Recognises the one answer by which Enable Banking says a bank session has
 * ended on the bank's side: HTTP 401 with a JSON body whose `error` is exactly
 * `"EXPIRED_SESSION"`. Observed in production on 2026-12-03, months before the
 * consent's own `valid_until` — from the 20:00 run on, every Lazur request
 * answered `{"code": 401, "error": "EXPIRED_SESSION", "detail": null,
 * "message": "Session is expired"}` (`docs/bank-behaviour.md` § Access).
 *
 * Deliberately narrow. A 401 is also what our own wrong application
 * credentials produce, and that must never retire a connection: any other
 * status, a 401 with any other `error`, no body, or a body that is not a JSON
 * object (the `{ raw_text }` wrapper of `rawResponseText.ts` included, which
 * has no `error` key) answers false.
 *
 * Pure and dependency-free (AGENTS.md, "Domain logic"): it reads the two
 * values `fetchBalances` and `fetchPage` already return on a refusal
 * (`httpStatus`, and `body` — the parsed JSON, or the raw-text wrapper), and
 * nothing is persisted from them beyond what is stored today (AC28).
 */
export function isExpiredSessionResponse(httpStatus: number | undefined, body: unknown): boolean {
  if (httpStatus !== 401) return false;
  if (typeof body !== "object" || body === null || Array.isArray(body)) return false;
  return (body as { error?: unknown }).error === "EXPIRED_SESSION";
}
