/**
 * #154: the sync's time budget (.ai/review/sync-deadline-154-impl.md, D1, D6).
 *
 * Measured 2026-10-25 (docs/production.md, "The scheduled sync"): the Edge Function is killed at
 * 150 s of wall clock, and whatever had not run by then never ran — the `sync_runs` row stayed
 * `running` and the second bank was never reached. A normal run takes about 73 s. So the run gives
 * itself a deadline well inside that limit:
 *
 *  - no bank request may still be running RUN_DEADLINE_MS (120 s) after the run started: each request's
 *    timeout is `min(REQUEST_TIMEOUT_MS, deadline − now)`, and a request is not started at all when
 *    fewer than MIN_REQUEST_BUDGET_MS (5 s) remain (`requestTimeoutMs`);
 *  - the post-run steps (pairing, stale hold marks, notifications) start only while at least
 *    POST_RUN_STEP_MIN_MS (15 s) remain before POST_RUN_LIMIT_MS (140 s) (`postRunStepMayStart`),
 *    and the notification step starts no new send past 140 s (`sendMayStart`).
 *
 * "Now" is a monotonic elapsed time in milliseconds since the run started — never `ports.now()`,
 * which is frozen for the whole run on purpose (syncRun.ts, `SyncRunPorts.now`). `monotonicElapsedMs`
 * is the real clock both runtimes have (`performance.now()`).
 *
 * Dependency-free with no I/O (AGENTS.md, Conventions); the one environment value it interprets is
 * handed in as a string by `supabase/functions/sync/index.ts`.
 */

/** D1: elapsed time after the run's start at which no bank request may still be running. */
export const RUN_DEADLINE_MS = 120_000;

/** D1: a bank request is not started when less than this remains before the deadline. */
export const MIN_REQUEST_BUDGET_MS = 5_000;

/** A bank request's own timeout when the deadline is further away than this. Matches
 * scripts/bootstrap-connection/index.ts's REQUEST_TIMEOUT_MS (moved here from sync/index.ts). */
export const REQUEST_TIMEOUT_MS = 30_000;

/** D6: elapsed time by which the post-run steps should be over, inside the 150 s kill. */
export const POST_RUN_LIMIT_MS = 140_000;

/** D6: a post-run step starts only while at least this much remains before POST_RUN_LIMIT_MS. */
export const POST_RUN_STEP_MIN_MS = 15_000;

/** D2/D7: the failure code of a request the deadline did not let start, or cut. */
export const TIME_BUDGET_ERROR_CODE = "time_budget";

/**
 * The test-only environment variable that shortens the run deadline (`runDeadlineFromEnv`). The
 * production function never has it; unset, the deadline is RUN_DEADLINE_MS.
 */
export const SYNC_TEST_RUN_DEADLINE_ENV_VAR = "SYNC_TEST_RUN_DEADLINE_MS";

/**
 * D1: the timeout of a bank request about to start with `remainingMs` left before the deadline —
 * `min(REQUEST_TIMEOUT_MS, remainingMs)` — or `null` when the request must not start at all because
 * fewer than MIN_REQUEST_BUDGET_MS remain.
 */
export function requestTimeoutMs(remainingMs: number): number | null {
  if (!(remainingMs >= MIN_REQUEST_BUDGET_MS)) return null;
  return Math.min(REQUEST_TIMEOUT_MS, remainingMs);
}

/**
 * D2: whether a failed bank request was cut by the deadline rather than failing on its own. True
 * only when its timeout was the deadline's (shorter than REQUEST_TIMEOUT_MS), no response body
 * arrived (a transport failure or an unreadable body — what an aborted request looks like), and the
 * deadline has now left too little time to start another request. A request that ran its full
 * REQUEST_TIMEOUT_MS is the bank's slowness (`network_error`), not the deadline's.
 */
export function wasCutByDeadline(params: {
  timeoutMs: number;
  responseBodyArrived: boolean;
  remainingAfterMs: number;
}): boolean {
  return (
    params.timeoutMs < REQUEST_TIMEOUT_MS &&
    !params.responseBodyArrived &&
    !(params.remainingAfterMs >= MIN_REQUEST_BUDGET_MS)
  );
}

/** D6: whether a post-run step may start at `elapsedMs` after the run's start. */
export function postRunStepMayStart(elapsedMs: number): boolean {
  return POST_RUN_LIMIT_MS - elapsedMs >= POST_RUN_STEP_MIN_MS;
}

/** D6: whether the notification step may start a new send at `elapsedMs` (not past 140 s). */
export function sendMayStart(elapsedMs: number): boolean {
  return elapsedMs <= POST_RUN_LIMIT_MS;
}

/**
 * The run deadline from SYNC_TEST_RUN_DEADLINE_MS's raw value. Unset, empty, or anything that is
 * not a positive whole number of milliseconds no larger than RUN_DEADLINE_MS → RUN_DEADLINE_MS: the
 * variable can only shorten the deadline, never lengthen it past the production value.
 */
export function runDeadlineFromEnv(raw: string | undefined): number {
  if (raw === undefined) return RUN_DEADLINE_MS;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return RUN_DEADLINE_MS;
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value <= 0 || value > RUN_DEADLINE_MS) return RUN_DEADLINE_MS;
  return value;
}

/** A real monotonic clock: milliseconds elapsed since this call. */
export function monotonicElapsedMs(): () => number {
  const start = performance.now();
  return () => performance.now() - start;
}
