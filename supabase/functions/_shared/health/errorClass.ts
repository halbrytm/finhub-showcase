/**
 * The error class of a bank that could not be synced (step 1.1 of
 * .ai/specs/2026-09-29-job3-trust-the-data.md, §4.1; AC9).
 *
 * `bank_connections.last_error` is written by the sync as `"{code} {endpoint}"`
 * (`supabase/functions/sync/index.ts`, `recordConnectionFailure`: `` `${errorCode} ${endpoint}` ``;
 * AC28 of the sync spec allows nothing else into it). The codes the sync can produce are:
 *   - `network_error`                         (`sync/index.ts`, `fetchPage` and `fetchBalances`)
 *   - `http_${status}`                        (the same two functions, for any non-2xx reply)
 *   - `body_read_failed`, `invalid_json`      (the same two functions)
 *   - `raw_payload_write_failed`              (`sync/index.ts`, `storeRawPayload`)
 *   - `page_limit_exceeded`                   (`_shared/eb/pageChain.ts`)
 *   - `unresolvable_account`                  (`_shared/eb/pageChain.ts`)
 *   - `unexpected_error`                      (`_shared/eb/syncRun.ts`, `failureForThrown`)
 *   - `unknown_error`                         (`_shared/eb/syncRun.ts`, a chain that stopped with no code)
 *   - `time_budget`                           (`_shared/eb/syncRun.ts`, #154: a request the run's deadline
 *                                              did not let start, or cut — `_shared/eb/deadline.ts`)
 *   - `no_accounts`                           (`_shared/eb/syncRun.ts`, #196: an active connection with no
 *                                              accounts stored; decided before the access is claimed)
 *
 * The mapping is the spec's, and only the spec's (plus #154's `time_budget`):
 *   - `http_429`                     -> "limit zapytań banku"
 *   - `http_400`, `http_500`-`http_599` -> "bank odrzucił zapytanie lub miał awarię"
 *   - `network_error`                -> "brak połączenia z bankiem"
 *   - `time_budget`                  -> "synchronizacja nie zdążyła — dokończy następna" (#154 D7, /cto's
 *                                       copy, flagged to /pm-cpo)
 *   - `no_accounts`                  -> "bank nie udostępnił żadnych kont" (#196, /cto's copy)
 *   - every other code               -> "nieznany błąd" (the listed ones above, and any other `http_*`)
 *
 * A code is read as a whole, never as a prefix: `http_4290` is not `http_429`. The text after the
 * first space (the endpoint) is never looked at.
 *
 * Dependency-free with no I/O (AGENTS.md, "Domain logic goes in supabase/functions/_shared/").
 */
import { TIME_BUDGET_ERROR_CODE } from "../eb/deadline.ts";

/** #196: the stored code of an active connection that has no accounts to sync. */
export const NO_ACCOUNTS_ERROR_CODE = "no_accounts";

/** The labels, in the words the screens show (Polish, spec §4.1). */
export const ERROR_CLASS = {
  RATE_LIMIT: "limit zapytań banku",
  BANK_REJECTED_OR_DOWN: "bank odrzucił zapytanie lub miał awarię",
  NO_CONNECTION: "brak połączenia z bankiem",
  /** #154 D7: the run's deadline stopped this bank's work; the next run resumes it. */
  TIME_BUDGET: "synchronizacja nie zdążyła — dokończy następna",
  /** #196: an active connection with no accounts; the bank shared none (restricted-mode linking). */
  NO_ACCOUNTS: "bank nie udostępnił żadnych kont",
  UNKNOWN: "nieznany błąd",
  /** Not a stored code: what a stale bank with no `last_error` gets (spec §4.1). */
  NO_SUCCESSFUL_SYNC: "brak udanej synchronizacji",
} as const;

export type ErrorClass = (typeof ERROR_CLASS)[keyof typeof ERROR_CLASS];

/** The classes a stored `last_error` can map to: every one except "brak udanej synchronizacji". */
export type StoredErrorClass = Exclude<ErrorClass, typeof ERROR_CLASS.NO_SUCCESSFUL_SYNC>;

const HTTP_CODE = /^http_(\d{3})$/;

/** The code part of a stored `last_error`: everything before the first whitespace. */
export function storedErrorCode(lastError: string): string {
  const match = /^\S+/.exec(lastError.trim());
  return match ? match[0] : "";
}

/** The class of a stored `last_error` (`"{code} {endpoint}"`). AC9. */
export function errorClassOf(lastError: string): StoredErrorClass {
  const code = storedErrorCode(lastError);
  if (code === "network_error") return ERROR_CLASS.NO_CONNECTION;
  if (code === TIME_BUDGET_ERROR_CODE) return ERROR_CLASS.TIME_BUDGET;
  if (code === NO_ACCOUNTS_ERROR_CODE) return ERROR_CLASS.NO_ACCOUNTS;
  const http = HTTP_CODE.exec(code);
  if (http) {
    const status = Number(http[1]);
    if (status === 429) return ERROR_CLASS.RATE_LIMIT;
    if (status === 400 || (status >= 500 && status <= 599)) {
      return ERROR_CLASS.BANK_REJECTED_OR_DOWN;
    }
  }
  return ERROR_CLASS.UNKNOWN;
}
