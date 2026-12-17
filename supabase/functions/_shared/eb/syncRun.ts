/**
 * Orchestrates one sync run across every active connection: claims the
 * PSD2 access budget once per connection, before any bank call for that
 * connection (AC15 clause 1, D1.4-D), then per account — fetches and
 * stores that account's balances before its transactions chain (§7.1,
 * step 1.6, D1.6-D: the balances call rides on the same claimed access,
 * never a second one; D1.6-I: this step is not optional — `fetchBalances`
 * and `storeAccountBalances` are required ports, so there is no way to
 * configure a caller that silently skips it), runs the chain through
 * `runAccountPageChain` (AC29, AC40), and records the run's outcome
 * (AC30, D1.4-G, D1.7-C).
 *
 * `updateAccountResumeState` is written twice per account that advances at
 * all: once after every page pageChain.ts reaches (durable against the
 * worker being killed outright, not only a failure the chain returns from
 * cleanly), and once more here after the chain returns, with its final
 * outcome — which is also what clears the state to null on completion.
 *
 * Step 1.7 adds two things this file did not carry before, both about
 * failures this file did not used to isolate:
 *
 *  - AC19/D1.7-D: each connection's whole processing — the claim, and
 *    every account's balances and transactions chain — is wrapped so a
 *    THROWN failure (a database write that rejects, not only a fetch that
 *    resolves to `ok: false`) isolates to that connection exactly as a
 *    *returned* failure already did. The run still moves on to the next
 *    connection either way, and this connection's own outcome — however
 *    many pages it durably stored before the throw — is still recorded.
 *  - D1.7-C: the run body as a whole is wrapped too, so a throw from
 *    outside any single connection's processing (`listActiveConnections`
 *    itself, most plausibly) still reaches `finishRun` with status
 *    `failed`, instead of leaving the row `running` forever because the
 *    exception escaped before anything ever recorded an outcome — the gap
 *    step 1.4's own report flagged and carried here. AC28 still binds
 *    either way: nothing about a thrown error is ever recorded beyond a
 *    fixed code, exactly like every returned failure this file already
 *    handled.
 *
 * AC16 (`bank_connections.last_successful_sync_at`) is decided here —
 * `successfulConnectionIds` on the result is exactly which connections
 * qualify — but written in `index.ts`, after `runSync` returns, for the
 * same reason D1.7-B is: the write is a plain per-connection update on a
 * different table, and adding a port for it would be a new required
 * member of `SyncRunPorts`, breaking every existing fixture built
 * against its current shape.
 *
 * D1.7-B (a `running` row from a worker that never got to finish at all,
 * abandoned by a *later* run) and D1.7-E (which single connection, if
 * any, this run is restricted to) are deliberately **not** here. Both are
 * decided before `runSync` is ever called: D1.7-B is a plain database
 * write `supabase/functions/sync/index.ts` makes directly, because it is
 * bookkeeping over rows outside any one run rather than a step inside
 * one, and folding it into `SyncRunPorts` would make it a new required
 * port — breaking every existing fixture that builds one, for a change
 * step 1.7 does not own (see the implementer's report). D1.7-E needs no
 * change here at all: this file has no notion of "one connection" versus
 * "every active one" — it only ever asks `ports.listActiveConnections()`
 * and processes whatever comes back, so which connections that is is
 * entirely `index.ts`'s question to answer.
 *
 * Dependency-free like pageChain.ts: every database and network effect is
 * an injected port. `supabase/functions/sync/index.ts` supplies the real
 * supabase-js client, the real `fetch` and the real clock — see AGENTS.md
 * "Shape" for step 1.4.
 *
 * Step 2.2 adds AC18: a rate limit (HTTP 429, §8) on either a connection's
 * balances call or any account's transactions page ends that connection's
 * whole run right there — no further bank call for it this run, including
 * that same account's own remaining pages and any sibling account still to
 * come — while every OTHER failure keeps the sibling-account behaviour
 * D1.4-H already established. See `isRateLimitErrorCode` below.
 *
 * Step 4.2 adds AC17's first half: before anything else for a connection —
 * before the access budget, before any bank call — its consent is checked
 * against `ports.now()` (`isConsentExpired`, `consent.ts`). Expired means
 * marked `expired` (`ports.markConnectionExpired`, only if still `active`)
 * and skipped outright: no access claimed, no fetch attempted. AC17's
 * second half ("or was rejected by the bank") is the expired-session answer
 * below, not a date check — see `consent.ts`'s comment on `isConsentExpired`.
 *
 * Expired bank session (observed 2026-12-03, `docs/bank-behaviour.md` §
 * Access): a balances call, a booked page or a hold page that answers HTTP
 * 401 with the body `error` exactly `"EXPIRED_SESSION"` (`isExpiredSessionResponse`,
 * `expiredSession.ts`) ends that connection's bank calls right there — no
 * further request for it this run, its other accounts skipped, pages already
 * stored kept — and marks it `rejected` (`ports.markConnectionRejected`, only
 * if still `active`). The failure itself is recorded as any other
 * (`http_401`). Any other 401 is an ordinary failure and retires nothing.
 *
 * Job 5 step 1.4 (.ai/specs/2026-09-29-job5-see-it-at-once.md §4.1) adds,
 * for an Lazur connection only and only when `ports.holdsEnabled`, after
 * every account's booked chain: each account's hold chain (the same page
 * chain, `transactionStatus: "HOLD"`, a no-op `recordProgress`, always from
 * the start, no access claimed), then pairing, then expiry. A hold-chain
 * failure is isolated (S8, AC7): only a 429 fails the connection, as AC18
 * says; anything else is recorded as a hold failure in the connection's
 * outcome (`holds.failures`), changes neither `successfulConnectionIds` nor
 * the run's status, and expires nothing — while pairing still runs against
 * the stored holds.
 *
 * #154 (.ai/review/sync-deadline-154-impl.md) adds the run's deadline
 * (`deadline.ts`): no bank request is started with fewer than 5 s left
 * before `RUN_DEADLINE_MS` (120 s after the run started, by an injected
 * monotonic clock — `SyncRunPorts.elapsedMs` — never `ports.now()`, which is
 * frozen), and each request's timeout is `min(REQUEST_TIMEOUT_MS, deadline −
 * now)`. A request the deadline did not let start, or cut, ends that
 * connection's work with a `time_budget` failure naming it (D2): stored pages
 * stay, a cut chain keeps its continuation key (#55), the hold stage skips
 * the cut account and every account the deadline kept the booked loop from
 * reaching, and a connection the deadline reached before its first request
 * claims no access (D3). Connections are processed oldest
 * `last_successful_sync_at` first, null first (D5, `orderConnectionsForRun`).
 *
 * #264 (.ai/review/sync-retry-impl.md): a balances call or booked transactions
 * page that comes back `network_error` (no answer at all within its timeout) is
 * sent once more, immediately, with the same parameters — only while at least
 * 2 × REQUEST_TIMEOUT_MS remain before the run's deadline, at most once per
 * connection per run, never for a hold page. The retry is recorded in the
 * connection outcome's optional `retries` (`RetryRecord`). See `withRetry`
 * inside `runSync`.
 *
 * Scope: no scheduling (phase 4).
 */
import {
  balancesEndpoint,
  parseBalancesResponse,
  type FetchBalancesResult,
  type ParsedBalance,
} from "./balances.ts";
import { isConsentExpired } from "./consent.ts";
import { isExpiredSessionResponse } from "./expiredSession.ts";
import {
  monotonicElapsedMs,
  REQUEST_TIMEOUT_MS,
  requestTimeoutMs,
  RUN_DEADLINE_MS,
  TIME_BUDGET_ERROR_CODE,
  wasCutByDeadline,
} from "./deadline.ts";
import {
  RawPageStoredError,
  runAccountPageChain,
  UnresolvableAccountError,
  type FetchPageResult,
  type StorePageResult,
} from "./pageChain.ts";
import { transactionsEndpoint, holdTransactionsEndpoint } from "./transactions.ts";
import { computeWindowDateFrom } from "./window.ts";
import { NO_ACCOUNTS_ERROR_CODE } from "../health/errorClass.ts";
import { selectHoldsToExpire, type HoldFetchOutcome, type PendingHold } from "../holds/expire.ts";
import { matchHoldsToBookedRows, type BookedCandidate, type HoldCandidate } from "../holds/match.ts";
import {
  holdEntryReferences,
  holdFetchDateFromFor,
  holdPairingWindows,
  type HoldPairingWindows,
} from "../holds/window.ts";

/**
 * D1.7-B: how long a `sync_runs` row may sit `running` before the *next*
 * run treats it as abandoned rather than merely slow. `index.ts` calls
 * `abandonCutoff` (below) directly, before it creates its own run's row —
 * see that file for why this lives outside `SyncRunPorts`.
 *
 * #154 D8: measured, no longer a guess. Supabase kills the Edge Function at
 * 150 s of wall clock (docs/production.md, "The scheduled sync": the
 * 2026-10-25 07:00 run booted 06:00:02 UTC and shut down at 06:02:32), so no
 * worker can still be running a row older than that — and the run's own
 * deadline (`deadline.ts`) aims to finish well inside it. A `running` row
 * older than five minutes therefore belongs to a worker that was killed, and
 * the margin over 150 s only absorbs clock skew between the database's
 * `started_at` and the next run's clock. Five minutes is shorter than the
 * gap between any two scheduled runs (hours), so the next run always closes
 * a killed run's row out.
 */
export const RUN_ABANDON_THRESHOLD_MS = 5 * 60 * 1000;

/**
 * Pure: the instant a `running` row's `started_at` must be older than, as
 * of `now`, to count as abandoned. Kept separate from the write itself so
 * the boundary — not only the database mutation — is directly testable
 * without a database at all.
 */
export function abandonCutoff(now: Date): Date {
  return new Date(now.getTime() - RUN_ABANDON_THRESHOLD_MS);
}

export interface AccountToSync {
  id: string;
  ebAccountUid: string;
  /** As already stored on `public.accounts` (AC32: written once at
   * bootstrap, never overwritten by a sync). Read here, not overwritten
   * here — step 1.6 only ever writes `kind` on this row, derived from this
   * value plus the balances response (D1.6-C).
   *
   * Required, not optional (D1.6-I): every caller states this account's
   * product, even when the bank sends none (`null`, matching Orbita —
   * §6 "accounts.kind"). A caller that cannot supply it cannot correctly
   * run the balances step at all. */
  product: string | null;
  resumeContinuationKey: string | null;
  resumeDateFrom: string | null;
}

export interface ConnectionToSync {
  id: string;
  lastSuccessfulSyncAt: Date | null;
  /** Step 4.2, AC17/AC36: the consent expiry the bank actually granted
   * (`bank_connections.consent_valid_until`), read here — never written by
   * this file — so `runSync` can decide, per connection per run, whether
   * that connection's consent is already expired (`isConsentExpired`,
   * `consent.ts`) before claiming any access or calling the bank for it. */
  consentValidUntil: Date;
  /** Job 5 §4.1: `bank_connections.institution_name`. The hold chains,
   * pairing and expiry run only when this is exactly `"Lazur"` (Orbita's
   * holds are unmeasured, spec §3). Required, not optional (docs/decisions.md,
   * 2026-09-20): a caller that cannot say which bank this is cannot say
   * whether to fetch holds. */
  institutionName: string;
  accounts: AccountToSync[];
}

/** Job 5 step 1.4: what a connection's hold stage did, numbers and fixed
 * codes only (AC28 — never an entry reference, an amount or a message). */
export interface HoldOutcome {
  /** Hold pages stored this run, across the connection's accounts. Not
   * included in `pages_fetched`, which keeps counting booked pages only. */
  pages_fetched: number;
  /** Hold-stage failures other than a 429 (a 429 is in the connection's
   * `failures`, as AC18 makes it a connection failure). These never fail the
   * connection and never change `last_successful_sync_at` or the run's
   * status (AC7, S8). */
  failures: { error_code: string; endpoint: string }[];
  /** Hold-page entries dropped before the upsert because the same
   * `(account, entry_reference)` is already stored as a booked row (the
   * `transactions_hold_shape` check refuses to demote it). */
  dropped_booked_entries: number;
  /** Pairs made by `pair_hold` this run. */
  paired: number;
  /** Holds marked `expired` this run. */
  expired: number;
}

/** #264: one retry of a request that came back `network_error`. `endpoint` is
 * written exactly as the same request's `failures` entry would be; `result` is
 * `"ok"` or the retry's own fixed error code (AC28 — nothing else). */
export interface RetryRecord {
  endpoint: string;
  error_code: "network_error";
  result: string;
}

/** One entry per connection considered by the run (D1.4-G): `connection_id`
 * and `pages_fetched` are step 1.7's own fields, unchanged (AC30's own
 * wording).
 *
 * Step 4.4 adds two fields, both ALWAYS present — an empty array when
 * nothing applies, never an absent key — so this shape is identical
 * whether or not anything failed:
 *
 *  - `failures` (AC60): one entry per call to
 *    `ports.recordConnectionFailure` for this connection this run, in the
 *    same order, carrying exactly the `errorCode`/`endpoint` that call
 *    was made with — including the per-connection `catch`'s own call,
 *    which this step makes carry a real code and endpoint (see
 *    `failureForThrown` below) instead of always
 *    `"unexpected_error"` / `"unknown"`. Nothing else about a
 *    failure — no message, no body, no stack — is ever added (AC28).
 *    Written once and never revisited by a later run: unlike
 *    `bank_connections.last_error`, which the next success clears (AC45),
 *    this array is this run's own permanent record of what went wrong,
 *    the gap the 2026-09-29 Lazur outage exposed (`docs/decisions.md`).
 *  - `windows` (AC62): one entry per account whose transactions chain this
 *    run starts — pushed the instant the chain's own `dateFrom` and
 *    `startContinuationKey` are decided, before `runAccountPageChain` is
 *    called, so "starts" is true regardless of how that chain then goes.
 *    `resumed` is exactly whether that `dateFrom` came from the account's
 *    stored resume state rather than a freshly computed window.
 *
 * Connections skipped as expired (AC17) or refused by the access budget
 * (AC15) carry `failures: []` and `windows: []` — considered (AC30), but
 * nothing was attempted for them. */
export interface ConnectionOutcome {
  connection_id: string;
  pages_fetched: number;
  failures: { error_code: string; endpoint: string }[];
  windows: { endpoint: string; date_from: string; resumed: boolean }[];
  /** Job 5 step 1.4: present only when this connection's hold stage ran
   * (Lazur, holds enabled, the access claimed) — absent otherwise, so every
   * existing outcome keeps exactly its shape. */
  holds?: HoldOutcome;
  /** #264: present only when a request of this connection was sent a second
   * time after a `network_error` — absent otherwise, so every outcome without a
   * retry keeps exactly its shape. At most one entry (one retry per connection
   * per run). */
  retries?: RetryRecord[];
}

export interface SyncRunResult {
  runId: string;
  /** AC44: `nothing_synced` when the run finished with no connection
   * failed AND `successfulConnectionIds` is empty — none were considered,
   * or every one was refused by the access budget. `failed` wins over
   * both other values whenever any connection failed, regardless of how
   * many others succeeded. `completed` is what remains: no failure, and
   * at least one connection synced successfully. See runSync's own
   * computation below and docs/decisions.md, 2026-09-23. */
  status: "completed" | "failed" | "nothing_synced";
  pagesFetched: number;
  connectionOutcomes: ConnectionOutcome[];
  accessesClaimed: number;
  /** AC16: exactly the connections whose fetch completed this run with no
   * failure — including one that fetched zero pages because the bank had
   * nothing new (a success), but never one that failed after fetching
   * some pages (not a success, however partial) and never one skipped
   * entirely by the access budget. `index.ts` uses this, once `runSync`
   * has returned, to move `bank_connections.last_successful_sync_at`
   * forward for exactly these connections.
   *
   * Deliberately its own field rather than a new property on
   * `ConnectionOutcome` (`{connection_id, pages_fetched}`): several
   * existing tests assert that array's exact shape with `.toEqual`, which
   * fails the moment an object in it carries a field the assertion did
   * not list, even with every existing field unchanged. */
  successfulConnectionIds: string[];
}

export interface SyncRunPorts {
  /** Called freely, any number of times; must return the same instant for
   * the whole run — the real implementation captures one `Date` per
   * invocation and returns it every time. */
  now(): Date;
  /** #154 D1: milliseconds elapsed since the run started, on a monotonic
   * clock (never `now()` above, which is frozen for the whole run). The run's
   * deadline is measured on it. `index.ts` supplies `performance.now()` since
   * the request arrived. Optional only so that every fixture written before
   * the deadline existed still compiles; absent, `runSync` measures from its
   * own start with `performance.now()` (`monotonicElapsedMs`) — the deadline
   * is enforced either way, never skipped. */
  elapsedMs?: () => number;
  /** #154 D1: the elapsed time at which no bank request may still be running.
   * Absent → `RUN_DEADLINE_MS` (120 s). `index.ts` passes a shorter value only
   * from the test-only `SYNC_TEST_RUN_DEADLINE_MS` (`runDeadlineFromEnv`). */
  runDeadlineMs?: number;
  listActiveConnections(): Promise<ConnectionToSync[]>;
  /** Step 4.2, AC17: marks this connection `expired` — and only if it is
   * still `active`, matching the same "only when it still holds" guard
   * `docs/decisions.md`'s 2026-09-19 bootstrap sweep already uses for the
   * same column. Called exactly once, for a connection `runSync` has just
   * determined is past its granted consent expiry (`isConsentExpired`),
   * before any access is claimed or any bank call is made for it this run
   * — so a repeat call on a connection already marked `expired` (by an
   * earlier run, or a concurrent one) is a harmless no-op, never a second
   * write that matters.
   *
   * Required, not optional (docs/decisions.md, 2026-09-20, "a port that can
   * be omitted is a feature that can vanish silently"): a caller without
   * this port would still need to skip an expired connection somehow, and
   * the only way to make that impossible to forget is to make the write
   * itself part of the contract. */
  markConnectionExpired(connectionId: string): Promise<void>;
  /** Marks this connection `rejected` — only if it is still `active`, the
   * guard `markConnectionExpired` has. Called once for a connection a bank
   * request of this run answered with the expired-session refusal
   * (`isExpiredSessionResponse`: HTTP 401, body `error` `"EXPIRED_SESSION"`),
   * after that failure is recorded and the connection's bank calls have
   * stopped. A repeat call on a row already `rejected` is a harmless no-op.
   *
   * Required, not optional, for the reason `markConnectionExpired` is
   * (docs/decisions.md, 2026-09-20): a caller that omits it would keep
   * calling a bank that has ended the session, with nothing to show why. */
  markConnectionRejected(connectionId: string): Promise<void>;
  /** AC15 clause 1 / D1.4-D: exactly one call per connection per run,
   * committed before any fetch for that connection. `allowed: false` means
   * this connection is skipped entirely — no fetch, no store — and the run
   * continues with the next connection. */
  claimConnectionAccess(connectionId: string): Promise<{ allowed: boolean }>;
  /** Step 1.6, D1.6-D: another call on the access already claimed above for
   * this connection — never a second claim. Called once per account, before
   * that account's transactions chain (§7.1).
   *
   * Required, not optional (D1.6-I): a caller that does not implement this
   * port would produce a sync that silently never fetches balances — no
   * error, no log, no partial write, just data that never arrives, which
   * looks identical to a quiet month or a bank that legitimately returned
   * nothing. This project has already paid for that exact failure shape
   * three times (a caller gate that silently refused everyone, a bootstrap
   * sweep that silently expired a working connection, a green test suite
   * that silently damaged real data — see docs/decisions.md). A required
   * port turns a caller's omission into a compile error, the cheapest place
   * this class of mistake can be caught. */
  fetchBalances(params: {
    accountUid: string;
    /** #154 D1: the request's timeout, `min(REQUEST_TIMEOUT_MS, deadline −
     * now)`, decided by `runSync`. */
    timeoutMs: number;
  }): Promise<FetchBalancesResult>;
  /** Step 1.6, D1.6-H: one port. `balances` and `kind` are already derived
   * together, by `parseBalancesResponse`, from the same stored response —
   * so a real implementation only ever writes them, never re-derives
   * either from the other. Required for the same reason `fetchBalances`
   * above is (D1.6-I). */
  storeAccountBalances(params: {
    accountId: string;
    balances: ParsedBalance[];
    kind: "card" | "current";
  }): Promise<void>;
  /** `transactionStatus: null` is today's booked request, unchanged;
   * `"HOLD"` adds `transaction_status=HOLD` (job 5 §4.1). Required, for the
   * reason `fetchBalances` is. */
  fetchPage(params: {
    accountUid: string;
    dateFrom: string;
    continuationKey: string | null;
    transactionStatus: "HOLD" | null;
    /** #154 D1: as `fetchBalances`'s. */
    timeoutMs: number;
  }): Promise<FetchPageResult>;
  /** `droppedHolds`: how many hold-page entries the page's normalisation
   * dropped because that entry reference is already a booked row (job 5
   * step 1.4); absent for any other page. */
  storeRawPayload(params: {
    connectionId: string;
    endpoint: string;
    pageIndex: number;
    payload: unknown;
    httpStatus: number;
  }): Promise<StorePageResult & { droppedHolds?: number }>;
  updateAccountResumeState(params: {
    accountId: string;
    resumeContinuationKey: string | null;
    resumeDateFrom: string | null;
  }): Promise<void>;
  /** AC28/D1.4-F: errorCode and endpoint are the only failure detail this
   * ever receives — callers must never pass anything richer (a response
   * body, a header, a request body, a query string). */
  recordConnectionFailure(params: {
    connectionId: string;
    errorCode: string;
    endpoint: string;
  }): Promise<void>;
  /** Job 5 §4.1, the rollback switch (§10): false means no hold fetch, no
   * pairing and no expiry for any connection. `index.ts` reads the
   * `HOLDS_ENABLED` environment variable and hands the result here, so this
   * file never reads the environment. */
  holdsEnabled: boolean;
  /** Job 5 §4.1 "Pair, then expire": the two pools the matcher needs for one
   * account — its holds (`pending`, or `expired` with a purchase date on or
   * after `expiredHoldsFrom`) and its unpaired booked rows (dated on or
   * after `bookedPoolFrom`, no hold pointing to them), each booked row
   * flagged `eligibleForPairing` when inserted at or after `eligibleInsertedFrom`.
   * The scoping is the port's; the rule is `../holds/match.ts`'s. */
  readHoldPools(
    params: { accountId: string } & HoldPairingWindows,
  ): Promise<{ holds: HoldCandidate[]; booked: BookedCandidate[] }>;
  /** `pair_hold(hold_id, booked_id)`, as `service_role`. */
  pairHold(params: { holdId: string; bookedId: string }): Promise<void>;
  /** Every `pending` hold of the account (`../holds/expire.ts` applies the
   * window itself). */
  readPendingHolds(params: { accountId: string }): Promise<PendingHold[]>;
  /** Marks these holds `expired` — only those still `pending`. */
  expireHolds(params: { holdIds: string[] }): Promise<void>;
  createRun(startedAt: Date): Promise<string>;
  finishRun(params: {
    runId: string;
    status: "completed" | "failed" | "nothing_synced";
    pagesFetched: number;
    connectionOutcomes: ConnectionOutcome[];
    accessCount: number;
  }): Promise<void>;
}

/**
 * AC18/§8: Enable Banking signals the PSD2-mandated rate limit — the
 * regulator caps an AISP at four accesses per 24 hours without the user
 * present (docs/decisions.md, 2026-09-16) — with HTTP 429. `fetchBalances`
 * and `fetchPage`'s real implementations (supabase/functions/sync/index.ts)
 * already encode every non-2xx HTTP status into `errorCode` as
 * `http_${status}` (D1.4-F) for every failure this file already handles —
 * so a real 429 already arrives here as exactly `"http_429"`, with no
 * change needed to that I/O layer. Checking that fixed string, rather than
 * reading a response body, is also what keeps this consistent with AC28:
 * nothing about recognising a rate limit ever inspects the bank's payload.
 */
function isRateLimitErrorCode(errorCode: string): boolean {
  return errorCode === "http_429";
}

/**
 * Step 4.4, AC61: recovers the distinct error code an
 * `UnresolvableAccountError` carries (thrown by
 * `supabase/functions/sync/index.ts`'s `normaliseAndUpsertPage`, wrapped
 * as `RawPageStoredError`'s own `cause` by that file's `storeRawPayload`)
 * so the per-connection `catch` below can record that specific code, and
 * the endpoint of the page that could not be resolved, instead of the fixed
 * `"unexpected_error"` / `"unknown"` every other thrown failure still falls
 * back to. AC28 still binds exactly as it does for every other call to
 * `recordConnectionFailure`: only this fixed code and the endpoint (already
 * persisted in `raw_payloads.endpoint`) are ever read off the thrown value,
 * never its message.
 */
function failureForThrown(err: unknown): { errorCode: string; endpoint: string } {
  if (err instanceof RawPageStoredError && err.cause instanceof UnresolvableAccountError) {
    return { errorCode: err.cause.errorCode, endpoint: err.cause.endpoint };
  }
  if (err instanceof UnresolvableAccountError) {
    return { errorCode: err.errorCode, endpoint: err.endpoint };
  }
  return { errorCode: "unexpected_error", endpoint: "unknown" };
}

/**
 * #154 D5: the order a run processes its connections in — oldest
 * `lastSuccessfulSyncAt` first, a connection that never synced (null) before
 * any that did — so a bank the previous run never reached goes first in the
 * next one. Stable: ties keep the order `listActiveConnections` gave.
 */
export function orderConnectionsForRun(connections: readonly ConnectionToSync[]): ConnectionToSync[] {
  return [...connections].sort((a, b) => {
    const left = a.lastSuccessfulSyncAt;
    const right = b.lastSuccessfulSyncAt;
    if (left === null && right === null) return 0;
    if (left === null) return -1;
    if (right === null) return 1;
    const difference = left.getTime() - right.getTime();
    return difference < 0 ? -1 : difference > 0 ? 1 : 0;
  });
}

export async function runSync(ports: SyncRunPorts): Promise<SyncRunResult> {
  // #154 D1: the clock starts before anything else this run does.
  const elapsedMs = ports.elapsedMs ?? monotonicElapsedMs();
  const deadlineMs = ports.runDeadlineMs ?? RUN_DEADLINE_MS;
  const remainingMs = () => deadlineMs - elapsedMs();

  /**
   * #154 D1/D2: every bank request goes through here. Not started at all
   * (no port call) when fewer than 5 s remain; otherwise started with
   * `min(REQUEST_TIMEOUT_MS, remaining)` as its timeout. Either way a request
   * the deadline stopped comes back as `time_budget` with no body — so
   * nothing is stored for it and a page chain keeps its last stored
   * continuation key (pageChain.ts: only an `http_4xx` on a resumed chain's
   * first page clears it).
   */
  const withinDeadline = async <R extends FetchPageResult | FetchBalancesResult>(
    send: (timeoutMs: number) => Promise<R>,
  ): Promise<R | { ok: false; errorCode: string; body?: undefined; httpStatus?: undefined }> => {
    const timeoutMs = requestTimeoutMs(remainingMs());
    if (timeoutMs === null) return { ok: false, errorCode: TIME_BUDGET_ERROR_CODE };
    const result = await send(timeoutMs);
    if (
      !result.ok &&
      wasCutByDeadline({
        timeoutMs,
        responseBodyArrived: result.body !== undefined,
        remainingAfterMs: remainingMs(),
      })
    ) {
      return { ok: false, errorCode: TIME_BUDGET_ERROR_CODE };
    }
    return result;
  };

  /**
   * #264 R1-R3, R8: a request that came back `network_error` is sent once more,
   * immediately, with identical parameters (`send` is called again unchanged) —
   * only when at that moment at least 2 × REQUEST_TIMEOUT_MS remain, so the
   * retry gets the full REQUEST_TIMEOUT_MS (and `wasCutByDeadline` can never
   * class it as cut) and 30 s still remain for the connections after it; and
   * only while `retryState.used` is false — one retry per connection per run,
   * whatever the retry's own result. Every other result (any HTTP status,
   * `body_read_failed`, `time_budget`, success) is returned as is. Used by the
   * balances call and the booked page fetch only, never by a hold page (R8).
   * The caller's request is stored only after this returns, from the final
   * result, so a failed first attempt leaves nothing behind (R7) and a
   * recovered one is downstream a first-attempt success (R4).
   */
  const withRetry = async <R extends FetchPageResult | FetchBalancesResult>(
    retryState: { used: boolean; records: RetryRecord[] },
    endpoint: string,
    send: (timeoutMs: number) => Promise<R>,
  ): Promise<R | { ok: false; errorCode: string; body?: undefined; httpStatus?: undefined }> => {
    const first = await withinDeadline(send);
    if (first.ok || first.errorCode !== "network_error") return first;
    if (retryState.used || !(remainingMs() >= 2 * REQUEST_TIMEOUT_MS)) return first;
    retryState.used = true;
    try {
      const second = await withinDeadline(send);
      retryState.records.push({
        endpoint,
        error_code: "network_error",
        result: second.ok ? "ok" : second.errorCode,
      });
      return second;
    } catch (err) {
      // The retry was sent and threw (a port that rejects): still on record,
      // with the fixed code the caller's catch records for the same throw.
      retryState.records.push({
        endpoint,
        error_code: "network_error",
        result: failureForThrown(err).errorCode,
      });
      throw err;
    }
  };

  const runId = await ports.createRun(ports.now());

  let pagesFetched = 0;
  let accessesClaimed = 0;
  let anyFailure = false;
  const connectionOutcomes: ConnectionOutcome[] = [];
  const successfulConnectionIds: string[] = [];

  // D1.7-C: everything from here down — listing connections and every
  // connection's own processing — is inside this run's own outer
  // isolation. A throw from anywhere in here (most plausibly
  // `listActiveConnections` itself; every throw *inside* one connection's
  // processing is already caught closer to its source below, by the
  // per-connection `catch` — this one exists for whatever is not) still
  // leaves `finishRun` reachable with status `failed`, rather than
  // leaving this row `running` forever because the exception escaped
  // before anything recorded an outcome. AC28 binds here exactly as it
  // does everywhere else in this file: nothing about the thrown error
  // itself — no message, no stack — is ever recorded, only the run's own
  // status.
  try {
    // #154 D5: oldest last success first, so the bank a deadline cut short
    // last time is reached first this time.
    const connections = orderConnectionsForRun(await ports.listActiveConnections());

    for (const connection of connections) {
      // Declared outside the try below so the catch can still report
      // however many pages this connection durably stored before
      // whatever failed — those pages are already safe in raw_payloads
      // regardless of what happens next (AC4), so the count remains
      // truthful even when the connection's run did not finish cleanly.
      let connectionPages = 0;
      // Step 4.4, AC60/AC62: accumulated the same way as connectionPages
      // just above, for the same reason — declared outside the try so the
      // catch below still has whatever this connection recorded before
      // whatever failed.
      const connectionFailures: { error_code: string; endpoint: string }[] = [];
      const connectionWindows: { endpoint: string; date_from: string; resumed: boolean }[] = [];
      // Job 5 step 1.4: declared outside the try for the same reason —
      // the catch below still reports whatever the hold stage had recorded.
      let holdOutcome: HoldOutcome | undefined;
      // #264 R3/R6: this connection's single retry — whether it is spent, and
      // the record of it. Outside the try for the same reason as the above.
      const retryState: { used: boolean; records: RetryRecord[] } = { used: false, records: [] };

      try {
        // Step 4.2, AC17 (first half), §4 "Consent": checked before the
        // access budget itself, and before any bank call — an expired
        // connection is not called at all, so it must never reach
        // `claimConnectionAccess` below. Marking the row happens exactly
        // once here, only if `isConsentExpired` says so; it stays
        // `active` and continues to the fetch below otherwise.
        //
        // Only a human re-authorising (the bootstrap script, §7.0) ever
        // sets a connection back to `active` — by inserting a brand-new
        // row, never by updating this one (docs/decisions.md, 2026-09-19,
        // "A new bank connection expires the old one, but only if it
        // works"). So once marked here, this row stays skipped by
        // `listActiveConnections`'s own `status = 'active'` filter
        // (`supabase/functions/sync/index.ts`) on every later run, even if
        // `consent_valid_until` were ever (wrongly) in the future again —
        // AC17 says "until a human re-authorises it", not "until the date
        // looks fresh again".
        if (isConsentExpired(connection.consentValidUntil, ports.now())) {
          await ports.markConnectionExpired(connection.id);
          // Same shape as a budget refusal just below: considered (AC30),
          // zero pages, no access claimed, not a failure and not a
          // success — so a run where every connection is expired reads as
          // `nothing_synced` (AC44), never `completed`. Step 4.4: nothing
          // was attempted, so both new arrays are empty.
          connectionOutcomes.push({
            connection_id: connection.id,
            pages_fetched: 0,
            failures: [],
            windows: [],
          });
          continue;
        }

        // #196: an active connection with no accounts has nothing to fetch, and
        // "nothing to fetch" must not read as "fetched, all quiet" — it is an
        // error, so job 3's health turns red instead of green. Decided here,
        // from `connection.accounts` (read from `public.accounts` by
        // `listActiveConnections`, no bank call), before `claimConnectionAccess`
        // below: no PSD2 access is spent on a connection that cannot use one.
        // Not in `successfulConnectionIds`, so its `last_successful_sync_at` is
        // not moved either. After the consent check above: an expired
        // connection is expired, not "without accounts".
        if (connection.accounts.length === 0) {
          const endpoint = "accounts";
          connectionFailures.push({ error_code: NO_ACCOUNTS_ERROR_CODE, endpoint });
          await ports.recordConnectionFailure({
            connectionId: connection.id,
            errorCode: NO_ACCOUNTS_ERROR_CODE,
            endpoint,
          });
          connectionOutcomes.push({
            connection_id: connection.id,
            pages_fetched: 0,
            failures: connectionFailures,
            windows: [],
          });
          anyFailure = true;
          continue;
        }

        // #154 D3: the deadline reached this connection before its first
        // bank request (its first account's balances call). No request, no
        // access claimed; the failure names the request it did not start.
        // (A connection with no accounts never gets here: #196 above.)
        const firstAccount = connection.accounts[0];
        if (firstAccount !== undefined && requestTimeoutMs(remainingMs()) === null) {
          const endpoint = balancesEndpoint(firstAccount.ebAccountUid);
          connectionFailures.push({ error_code: TIME_BUDGET_ERROR_CODE, endpoint });
          await ports.recordConnectionFailure({
            connectionId: connection.id,
            errorCode: TIME_BUDGET_ERROR_CODE,
            endpoint,
          });
          connectionOutcomes.push({
            connection_id: connection.id,
            pages_fetched: 0,
            failures: connectionFailures,
            windows: [],
          });
          anyFailure = true;
          continue;
        }

        const claim = await ports.claimConnectionAccess(connection.id);
        if (!claim.allowed) {
          // D1.4-D: refused means skipped entirely — no bank call at all
          // — but the run still records that this connection was
          // considered (AC30: "for each sync run and connection"). Step
          // 4.4: nothing was attempted, so both new arrays are empty.
          connectionOutcomes.push({
            connection_id: connection.id,
            pages_fetched: 0,
            failures: [],
            windows: [],
          });
          continue;
        }
        accessesClaimed++;

        let connectionFailed = false;
        // AC18: set the instant a 429 ends this connection's booked work, so
        // the hold stage below makes no further bank call for it.
        let rateLimited = false;
        // The bank answered 401 `EXPIRED_SESSION` to a request of this
        // connection this run (`isExpiredSessionResponse`): no further bank
        // call for it, and it is marked `rejected` after the account loop.
        let sessionRejected = false;
        // #53: accounts whose transactions chain threw this run. The hold
        // stage skips them entirely (no HOLD fetch, no pairing, no expiry).
        const threwAccountIds = new Set<string>();
        // #154 D2: the account whose balances call or booked chain the
        // deadline stopped, and every account after it the booked loop never
        // reached. The hold stage skips them as it skips a thrown chain (#53).
        const deadlineStoppedAccountIds = new Set<string>();
        const stopForDeadline = (fromIndex: number) => {
          for (const later of connection.accounts.slice(fromIndex)) deadlineStoppedAccountIds.add(later.id);
        };

        for (const [accountIndex, account] of connection.accounts.entries()) {
          // Step 1.6, §7.1, D1.6-I: balances before this account's transactions
          // chain, on the access already claimed above for this connection
          // (D1.6-D — no second claim), unconditionally — there is no ports
          // configuration that skips this block; `fetchBalances` and
          // `storeAccountBalances` are required (see SyncRunPorts above). AC4's
          // ordering holds the same way it does for a transactions page: the
          // raw response is stored, and its store is awaited to completion,
          // before anything is derived from it.
          const balancesPath = balancesEndpoint(account.ebAccountUid);
          // #172 (code review B5): this block is isolated per account on its
          // own, like the transactions chain below (#53). A RETURNED failure
          // is handled inside it (D1.6-F); a THROWN one — the fetch port, the
          // raw store, `parseBalancesResponse` refusing the bank's shape, the
          // balances store — is caught by the `catch` that closes the block
          // and ends only this account's balances step. A `break` inside it
          // (429 AC18, deadline #154 D2) still leaves the account loop.
          // #172 B3: what the bank's answer already decided — a 429 ends the connection (AC18), the deadline stops it
          // (#154 D2) — kept outside the `try`, so a throw while storing or recording that answer still stops it.
          let balancesStop: "rate-limit" | "deadline" | "session-rejected" | null = null;
          try {
          const balancesFetch = await withRetry(retryState, balancesPath, (timeoutMs) =>
            ports.fetchBalances({ accountUid: account.ebAccountUid, timeoutMs }),
          );
          if (!balancesFetch.ok) {
            if (isExpiredSessionResponse(balancesFetch.httpStatus, balancesFetch.body)) {
              balancesStop = "session-rejected";
            } else if (isRateLimitErrorCode(balancesFetch.errorCode)) balancesStop = "rate-limit";
            else if (balancesFetch.errorCode === TIME_BUDGET_ERROR_CODE) balancesStop = "deadline";
          }
          if (balancesFetch.ok) {
            const stored = await ports.storeRawPayload({
              connectionId: connection.id,
              endpoint: balancesPath,
              pageIndex: 0,
              payload: balancesFetch.body,
              httpStatus: balancesFetch.httpStatus,
            });
            if (stored.ok) {
              const parsed = parseBalancesResponse(balancesFetch.body, account.product);
              await ports.storeAccountBalances({
                accountId: account.id,
                balances: parsed.balances,
                kind: parsed.kind,
              });
            } else {
              // D1.6-F: the raw row itself could not be written — nothing to
              // derive from safely. Marks the connection failed for the run's
              // status, but this account's transactions chain still runs
              // below, and so do its sibling accounts.
              connectionFailed = true;
              // Step 4.4, AC60: recorded in lockstep with the port call
              // just below, same code and endpoint.
              connectionFailures.push({ error_code: stored.errorCode, endpoint: balancesPath });
              await ports.recordConnectionFailure({
                connectionId: connection.id,
                errorCode: stored.errorCode,
                endpoint: balancesPath,
              });
            }
          } else {
            // D1.6-F / AC4: a refusal the bank actually sent is still stored,
            // under this account's balances endpoint — whatever body
            // arrived, exactly as a failed transactions page is
            // (pageChain.ts). Only a transport failure (no response reached
            // this process) has nothing to store.
            if (balancesFetch.body !== undefined) {
              await ports.storeRawPayload({
                connectionId: connection.id,
                endpoint: balancesPath,
                pageIndex: 0,
                payload: balancesFetch.body,
                httpStatus: balancesFetch.httpStatus ?? 0,
              });
            }
            connectionFailed = true;
            // Step 4.4, AC60: recorded in lockstep with the port call just
            // below, same code and endpoint.
            connectionFailures.push({ error_code: balancesFetch.errorCode, endpoint: balancesPath });
            await ports.recordConnectionFailure({
              connectionId: connection.id,
              errorCode: balancesFetch.errorCode,
              endpoint: balancesPath,
            });
            if (balancesStop === "session-rejected") {
              // The bank ended the session: every later request of this
              // connection would be refused the same way, so none is made —
              // not this account's transactions chain, not a sibling, not a
              // hold page. The failure is recorded just above; the row is
              // marked `rejected` once the account loop is left.
              sessionRejected = true;
              break;
            }
            if (isRateLimitErrorCode(balancesFetch.errorCode)) {
              // AC18: a rate limit ends this connection's run outright —
              // no further bank call for this connection this run,
              // including this same account's own transactions chain
              // (never reached below) and any sibling account still to
              // come. Every other balances failure keeps falling through
              // to the transactions chain below, exactly as D1.6-F already
              // documents and the "records distinguishable balance and
              // transaction failures" test already locks in.
              rateLimited = true;
              break;
            }
            if (balancesFetch.errorCode === TIME_BUDGET_ERROR_CODE) {
              // #154 D2: the deadline stopped this connection's work at this
              // account's balances call — recorded just above, naming it. No
              // further bank call for it this run: its transactions chain and
              // every later account would only be refused the same way.
              stopForDeadline(accountIndex);
              break;
            }
          }
          } catch (err) {
            // #172: a throw anywhere in this account's balances step. Recorded
            // as a connection failure naming the balances endpoint, with the
            // code #53 records for a thrown chain (`failureForThrown`:
            // "unexpected_error" unless the thrown value carries its own
            // distinct code) — only that fixed code and the endpoint, never
            // the message (AC28). The account is NOT added to
            // `threwAccountIds`: as for a returned balances failure
            // (D1.6-F), its transactions chain still runs below and its hold
            // stage is unaffected; siblings are untouched.
            connectionFailed = true;
            const { errorCode } = failureForThrown(err);
            connectionFailures.push({ error_code: errorCode, endpoint: balancesPath });
            try {
              await ports.recordConnectionFailure({
                connectionId: connection.id,
                errorCode,
                endpoint: balancesPath,
              });
            } catch {
              // The failure is already in this connection's outcome above.
            }
            // B3: the answer the bank gave still stands, whatever threw after it.
            if (balancesStop === "session-rejected") {
              sessionRejected = true;
              break;
            }
            if (balancesStop === "rate-limit") {
              rateLimited = true;
              break;
            }
            if (balancesStop === "deadline") {
              stopForDeadline(accountIndex);
              break;
            }
          }

          // #53 (B2): this account's transactions chain is isolated on its
          // own. A THROWN failure (a payload that fails to parse, a store that
          // rejects) ends this account's chain only; sibling accounts are
          // still fetched. A 429 never throws: it is a returned outcome, and
          // still ends the whole connection below (AC18).
          try {
          let dateFrom: string;
          let startContinuationKey: string | null;
          let resumedFromStoredState: boolean;
          if (account.resumeContinuationKey !== null && account.resumeDateFrom !== null) {
            // D1.4-B: a resumed chain replays the window its resume state was
            // stored with, never a window recomputed for "now".
            dateFrom = account.resumeDateFrom;
            startContinuationKey = account.resumeContinuationKey;
            resumedFromStoredState = true;
          } else {
            dateFrom = computeWindowDateFrom(connection.lastSuccessfulSyncAt, ports.now(), connection.institutionName);
            startContinuationKey = null;
            resumedFromStoredState = false;
          }

          const endpoint = transactionsEndpoint(account.ebAccountUid);

          // Step 4.4, AC62: one entry per account whose chain starts,
          // recorded now — before runAccountPageChain is ever called —
          // because "starts" holds regardless of whether the chain then
          // completes, fails, or is cut short by a rate limit on this same
          // account's own transactions call (§8, below).
          connectionWindows.push({ endpoint, date_from: dateFrom, resumed: resumedFromStoredState });

          // AC30, fixed post-verification: pageChain.ts counts a page
          // toward its own `pagesFetched` at exactly one point — line 190
          // (`pagesFetched++`), reached only when the fetch for that page
          // resolved `ok: true` (checked line 137) AND storing it resolved
          // `ok: true` (checked line 180). A stored refusal (AC4 stores
          // those too, at line 152-159 on a *failed* fetch) is never
          // counted, and neither is a page whose store itself failed. That
          // increment happens BEFORE `recordProgress` (pageChain.ts's own
          // last await before looping to the next page) — so a
          // `recordProgress` that throws propagates straight out of
          // `runAccountPageChain` without ever returning a
          // `PageChainOutcome`, and `outcome.pagesFetched` below would
          // then be read off a promise that never resolved: the account's
          // whole per-connection `catch` (D1.7-D) would report every page
          // this account durably stored as never fetched, even though
          // AC4 already made every one of them durable in raw_payloads.
          //
          // Fixed here, not in pageChain.ts (out of this step's scope,
          // and depended on elsewhere): `fetchPage` and `storePage` below
          // are always called in that order, at most one storePage per
          // fetchPage, so a closure flag set by the one and read by the
          // other reproduces pageChain.ts's own `fetched.ok && stored.ok`
          // condition exactly, without re-reading its source at runtime.
          // Counted the instant a page is confirmed stored — directly
          // into the outer `pagesFetched`/`connectionPages`, which is what
          // makes the count survive a later throw from `recordProgress` —
          // rather than accumulated locally and added only once the whole
          // chain returns.
          let lastFetchWasOk = false;
          const outcome = await runAccountPageChain(
            {
              fetchPage: async (fetchParams) => {
                // Job 5 step 1.4: `null` is the booked request exactly as it
                // was before holds existed.
                // #264: a booked page that gets no answer is retried once (R1);
                // `fetchParams` is the chain's own, so the retry is identical.
                const fetched = await withRetry(retryState, endpoint, (timeoutMs) =>
                  ports.fetchPage({ ...fetchParams, transactionStatus: null, timeoutMs }),
                );
                lastFetchWasOk = fetched.ok;
                // The page chain returns only an error code, not the body this
                // decision needs — so it is taken here, from the refusal itself.
                if (!fetched.ok && isExpiredSessionResponse(fetched.httpStatus, fetched.body)) {
                  sessionRejected = true;
                }
                return fetched;
              },
              storePage: async ({ pageIndex, payload, httpStatus }) => {
                try {
                  const stored = await ports.storeRawPayload({
                    connectionId: connection.id,
                    endpoint,
                    pageIndex,
                    payload,
                    httpStatus,
                  });
                  if (lastFetchWasOk && stored.ok) {
                    pagesFetched++;
                    connectionPages++;
                  }
                  return stored;
                } catch (err) {
                  // Step 2.1 round 1, AC30: ports.storeRawPayload can throw
                  // AFTER its raw row already committed (RawPageStoredError,
                  // pageChain.ts — the known case is mapperFor's
                  // unknown-institution failure). That page is durably
                  // stored either way, so it counts exactly as a
                  // `{ ok: true }` return would, before this rethrows the
                  // same failure for the account loop's own try/catch
                  // (D1.7-D) to isolate and record on this connection
                  // exactly as it already does for any other thrown error.
                  if (lastFetchWasOk && err instanceof RawPageStoredError) {
                    pagesFetched++;
                    connectionPages++;
                  }
                  throw err;
                }
              },
              // Reuses the same port the end-of-chain write below uses: a
              // per-page progress write is not a new kind of effect, just an
              // earlier one. See pageChain.ts's PageChainPorts.recordProgress —
              // this is what survives the worker being killed mid-chain, not
              // only a failure the chain returns from cleanly.
              recordProgress: ({ continuationKey, dateFrom: reachedDateFrom }) =>
                ports.updateAccountResumeState({
                  accountId: account.id,
                  resumeContinuationKey: continuationKey,
                  resumeDateFrom: reachedDateFrom,
                }),
            },
            {
              accountUid: account.ebAccountUid,
              dateFrom,
              startContinuationKey,
              // Lazur pages newest to oldest and ignores the date filter
              // (docs/bank-behaviour.md): stop once a page is wholly older
              // than this chain's dateFrom. Every other bank pages as before.
              stopWhenPageWhollyOlder: connection.institutionName === "Lazur",
            },
          );

          // Deliberately not `pagesFetched += outcome.pagesFetched` (and
          // the same for `connectionPages`): the storePage wrapper above
          // already added every page this call counts, the instant each
          // was stored — adding `outcome.pagesFetched` again here, on the
          // (normal, non-throwing) path where it is available, would
          // double-count every one of them, since both figures count the
          // exact same events the exact same way.

          await ports.updateAccountResumeState({
            accountId: account.id,
            resumeContinuationKey: outcome.resumeContinuationKey,
            resumeDateFrom: outcome.resumeDateFrom,
          });

          if (!outcome.completed) {
            connectionFailed = true;
            // Step 4.4, AC60: recorded in lockstep with the port call just
            // below, same code and endpoint.
            connectionFailures.push({
              error_code: outcome.errorCode ?? "unknown_error",
              endpoint,
            });
            await ports.recordConnectionFailure({
              connectionId: connection.id,
              errorCode: outcome.errorCode ?? "unknown_error",
              endpoint,
            });
            if (sessionRejected) {
              // Recorded just above, as any chain failure is, and the resume
              // write before it kept what was reached. Nothing more for this
              // connection this run: no sibling account, no hold page.
              break;
            }
            if (isRateLimitErrorCode(outcome.errorCode ?? "")) {
              // AC18: unlike every other page-chain failure below, a rate
              // limit ends this connection's run — no sibling account is
              // attempted after it, this run. AC40 is unaffected: the
              // resume-state write just above already made this account's
              // reached point (if any) durable before this check ever
              // runs, whether or not a sibling ever gets a turn.
              rateLimited = true;
              break;
            }
            if (outcome.errorCode === TIME_BUDGET_ERROR_CODE) {
              // #154 D2: the deadline cut this chain, or did not let its next
              // page start. The pages already stored stay, and the resume
              // write just above kept the continuation key it had reached, so
              // the next run resumes it (#55). Nothing later this run.
              stopForDeadline(accountIndex);
              break;
            }
            // Deliberately not `break` otherwise: a failure on one account
            // does not stop its siblings on the same connection. Each
            // account's resume state and already-stored pages are
            // independent of the others, so a completed account's work is
            // never undone by a later account's failure, and a failure on
            // account 2 does not silently skip account 3 — unless that
            // failure was itself a rate limit (above).
          }
          } catch (err) {
            // Recorded exactly as the per-connection catch records a thrown
            // failure (fixed code and endpoint, AC28; the connection fails, so
            // the run outcome and `last_error`, and with it the alarm, still
            // fire), but the loop moves on to the next account instead of
            // ending the connection.
            connectionFailed = true;
            threwAccountIds.add(account.id);
            // Sync errors told apart §6: a throw with no endpoint of its own
            // is stored naming this account's transactions endpoint, never
            // `unknown`, so the screens can tell which account's part failed.
            const thrown = failureForThrown(err);
            const errorCode = thrown.errorCode;
            const failureEndpoint =
              thrown.endpoint === "unknown" ? transactionsEndpoint(account.ebAccountUid) : thrown.endpoint;
            connectionFailures.push({ error_code: errorCode, endpoint: failureEndpoint });
            try {
              await ports.recordConnectionFailure({
                connectionId: connection.id,
                errorCode,
                endpoint: failureEndpoint,
              });
            } catch {
              // The failure is already in this connection's outcome above.
            }
            // A refusal that ended the session was seen before whatever threw
            // (its raw row, say): the answer still stands (as balances' B3).
            if (sessionRejected) break;
          }
        }

        // Job 5 step 1.4, §4.1: the hold stage. Lazur only, and only while
        // the rollback switch (§10) is on. It runs after every account's
        // booked chain (above), whatever those chains' outcomes — except
        // that a rate limit already ended this connection's bank calls
        // (AC18), which `rateLimited` carries.
        if (ports.holdsEnabled && connection.institutionName === "Lazur") {
          const outcomeOfHolds: HoldOutcome = {
            pages_fetched: 0,
            failures: [],
            dropped_booked_entries: 0,
            paired: 0,
            expired: 0,
          };
          holdOutcome = outcomeOfHolds;
          const holdFetchByAccount = new Map<string, HoldFetchOutcome>();
          const pendingByAccount = new Map<string, PendingHold[]>();

          for (const account of connection.accounts) {
            if (rateLimited || sessionRejected) break;
            if (threwAccountIds.has(account.id) || deadlineStoppedAccountIds.has(account.id)) continue;
            const holdEndpoint = holdTransactionsEndpoint(account.ebAccountUid);
            // #54: widen the fetch down to this account's oldest pending hold
            // (never past 89 days), so absence from it proves expiry. The
            // pending list is read once, here, and reused for expiry below;
            // if it cannot be read the default window is used and expiry is
            // skipped for this account.
            let pendingHolds: PendingHold[] | null = null;
            try {
              pendingHolds = await ports.readPendingHolds({ accountId: account.id });
            } catch {
              outcomeOfHolds.failures.push({ error_code: "hold_expiry_failed", endpoint: "read_pending_holds" });
            }
            if (pendingHolds !== null) pendingByAccount.set(account.id, pendingHolds);
            const windowStart = holdFetchDateFromFor(
              ports.now(),
              (pendingHolds ?? []).map((hold) => hold.transactionDateResolved),
            );
            const fetchedEntryReferences = new Set<string>();
            let lastHoldFetchWasOk = false;
            try {
              // Always from the start, a no-op `recordProgress` (the booked
              // resume state `accounts.resume_*` is never touched), and no
              // access claimed: it rides on the one claimed above (AC1).
              const holdChain = await runAccountPageChain(
                {
                  fetchPage: async (fetchParams) => {
                    // #154 D1: a hold request the deadline does not let start
                    // (or cuts) comes back `time_budget` and is a hold failure
                    // only (AC7), like any other non-429 hold failure below.
                    const fetched = await withinDeadline((timeoutMs) =>
                      ports.fetchPage({ ...fetchParams, transactionStatus: "HOLD", timeoutMs }),
                    );
                    lastHoldFetchWasOk = fetched.ok;
                    if (!fetched.ok && isExpiredSessionResponse(fetched.httpStatus, fetched.body)) {
                      sessionRejected = true;
                    }
                    if (fetched.ok) {
                      for (const reference of holdEntryReferences(fetched.body)) {
                        fetchedEntryReferences.add(reference);
                      }
                    }
                    return fetched;
                  },
                  storePage: async ({ pageIndex, payload, httpStatus }) => {
                    try {
                      const stored = await ports.storeRawPayload({
                        connectionId: connection.id,
                        endpoint: holdEndpoint,
                        pageIndex,
                        payload,
                        httpStatus,
                      });
                      if (lastHoldFetchWasOk && stored.ok) {
                        outcomeOfHolds.pages_fetched++;
                        outcomeOfHolds.dropped_booked_entries += stored.droppedHolds ?? 0;
                      }
                      return stored;
                    } catch (err) {
                      // As for a booked page: the raw row is durable even
                      // though normalising it failed.
                      if (lastHoldFetchWasOk && err instanceof RawPageStoredError) {
                        outcomeOfHolds.pages_fetched++;
                      }
                      throw err;
                    }
                  },
                  recordProgress: () => Promise.resolve(),
                },
                {
                  accountUid: account.ebAccountUid,
                  dateFrom: windowStart,
                  startContinuationKey: null,
                },
              );

              if (holdChain.completed) {
                holdFetchByAccount.set(account.id, {
                  kind: "completed",
                  fetchedEntryReferences,
                  windowStart,
                });
              } else {
                const errorCode = holdChain.errorCode ?? "unknown_error";
                if (sessionRejected) {
                  // The bank ended the session on a hold page: unlike any
                  // other hold failure this fails the connection, recorded as
                  // a 429 on the hold chain is, and ends its bank calls.
                  connectionFailed = true;
                  connectionFailures.push({ error_code: errorCode, endpoint: holdEndpoint });
                  await ports.recordConnectionFailure({
                    connectionId: connection.id,
                    errorCode,
                    endpoint: holdEndpoint,
                  });
                  break;
                }
                if (isRateLimitErrorCode(errorCode)) {
                  // AC18, §4.1: a 429 on the hold chain fails the connection
                  // exactly as one on a booked chain does — recorded as a
                  // connection failure — and ends its bank calls. The booked
                  // chains already ran.
                  connectionFailed = true;
                  rateLimited = true;
                  connectionFailures.push({ error_code: errorCode, endpoint: holdEndpoint });
                  await ports.recordConnectionFailure({
                    connectionId: connection.id,
                    errorCode,
                    endpoint: holdEndpoint,
                  });
                  break;
                }
                // AC7, S8: any other hold failure is a hold failure only.
                // Deliberately NOT `recordConnectionFailure`: that writes
                // `bank_connections.last_error`, which job 3's alarm reads.
                outcomeOfHolds.failures.push({ error_code: errorCode, endpoint: holdEndpoint });
              }
            } catch (err) {
              // A thrown failure (a store that rejects, a normalisation that
              // throws) is a hold failure too, with the same fixed codes the
              // booked path records for it (AC28).
              const { errorCode, endpoint: failureEndpoint } = failureForThrown(err);
              outcomeOfHolds.failures.push({ error_code: errorCode, endpoint: failureEndpoint });
              // The session ended on this hold page before whatever threw:
              // still no further bank call, and the connection still fails.
              if (sessionRejected) {
                connectionFailed = true;
                connectionFailures.push({ error_code: "http_401", endpoint: holdEndpoint });
                try {
                  await ports.recordConnectionFailure({
                    connectionId: connection.id,
                    errorCode: "http_401",
                    endpoint: holdEndpoint,
                  });
                } catch {
                  // Already in this connection's outcome above.
                }
                break;
              }
            }
          }

          // Pairing, then expiry, per account. Pairing runs against the
          // stored holds even when the hold fetch failed or never ran
          // (§4.1), and repairs a crash between storing a booked row and
          // pairing it on the next run (AC10: the pool is re-read every
          // run). Expiry runs only for an account whose hold chain
          // completed (AC6, AC7: `selectHoldsToExpire` returns nothing from
          // anything else). Each step is isolated: a database failure here
          // is a hold failure, never a connection failure.
          for (const account of connection.accounts) {
            if (threwAccountIds.has(account.id) || deadlineStoppedAccountIds.has(account.id)) continue;
            try {
              const pools = await ports.readHoldPools({
                accountId: account.id,
                ...holdPairingWindows(ports.now()),
              });
              for (const match of matchHoldsToBookedRows(pools.holds, pools.booked)) {
                try {
                  await ports.pairHold(match);
                  outcomeOfHolds.paired++;
                } catch {
                  outcomeOfHolds.failures.push({ error_code: "hold_pairing_failed", endpoint: "pair_hold" });
                }
              }
            } catch {
              outcomeOfHolds.failures.push({ error_code: "hold_pairing_failed", endpoint: "read_hold_pools" });
            }

            const holdFetch = holdFetchByAccount.get(account.id) ?? { kind: "failed" as const };
            const pending = pendingByAccount.get(account.id);
            if (holdFetch.kind !== "completed" || pending === undefined) continue;
            try {
              const toExpire = selectHoldsToExpire(pending, holdFetch);
              if (toExpire.length > 0) {
                await ports.expireHolds({ holdIds: toExpire.map((hold) => hold.id) });
                outcomeOfHolds.expired += toExpire.length;
              }
            } catch {
              outcomeOfHolds.failures.push({ error_code: "hold_expiry_failed", endpoint: "expire_holds" });
            }
          }
        }

        // Only after the failure is recorded and every bank call for this
        // connection has stopped; a throw here is this connection's failure
        // like any other (the catch below), never a silent skip.
        if (sessionRejected) await ports.markConnectionRejected(connection.id);

        connectionOutcomes.push({
          connection_id: connection.id,
          pages_fetched: connectionPages,
          failures: connectionFailures,
          windows: connectionWindows,
          ...(holdOutcome === undefined ? {} : { holds: holdOutcome }),
          ...(retryState.records.length === 0 ? {} : { retries: retryState.records }),
        });
        if (connectionFailed) {
          anyFailure = true;
        } else {
          // AC16: this connection's own fetch completed with no failure
          // this run — including zero pages fetched, because "nothing to
          // fetch" and "could not fetch" must not look alike.
          successfulConnectionIds.push(connection.id);
        }
      } catch (err) {
        // AC19/D1.7-D: a THROWN failure anywhere in this connection's own
        // processing above — a claim, a balances write, a page fetch, a
        // resume-state write, a failure record itself — isolates to this
        // connection exactly as a *returned* failure already did. The run
        // still moves on to the next connection. `connectionPages` holds
        // whatever this connection durably stored before the throw
        // (possibly 0, if the claim itself is what failed) — still a
        // truthful count, because AC4 already made those pages durable
        // before anything derived from them, and nothing about a later
        // throw undoes an earlier successful store.
        anyFailure = true;
        // Step 4.4, AC60/AC61: previously always "unexpected_error", with
        // no way for any specific thrown failure to say more. Bound
        // (`err`) so `failureForThrown` can recover
        // `UnresolvableAccountError`'s own code and endpoint (AC61) off it;
        // every other thrown value — including a raw Postgres error, a
        // malformed-amount parse failure (D1.5-B), or `mapperFor`'s
        // unknown-institution throw — still resolves to the same
        // "unexpected_error" / "unknown" as before. AC28 is unaffected
        // either way: only this fixed code and the endpoint are ever read
        // off `err`, never its message.
        const { errorCode, endpoint: failureEndpoint } = failureForThrown(err);
        connectionFailures.push({ error_code: errorCode, endpoint: failureEndpoint });
        connectionOutcomes.push({
          connection_id: connection.id,
          pages_fetched: connectionPages,
          failures: connectionFailures,
          windows: connectionWindows,
          ...(holdOutcome === undefined ? {} : { holds: holdOutcome }),
          ...(retryState.records.length === 0 ? {} : { retries: retryState.records }),
        });
        try {
          // Best effort, for the same observability every *returned*
          // failure above already gets on `bank_connections.last_error`.
          // AC28 bounds this exactly like every other call to this port:
          // a fixed code and an endpoint (the unresolvable page's own, or
          // the fixed placeholder "unknown"), never the thrown error's own
          // message — which could be a raw Postgres error, a
          // malformed-amount parse failure (D1.5-B), or anything else
          // unanticipated.
          await ports.recordConnectionFailure({
            connectionId: connection.id,
            errorCode,
            endpoint: failureEndpoint,
          });
        } catch {
          // This connection's outcome above is already recorded and the
          // run already continues either way — a failure to also record
          // `last_error` must not undo either of those.
        }
      }
    }
  } catch {
    // D1.7-C: something failed outside any single connection's own
    // isolation — `listActiveConnections` itself, most plausibly. No
    // connection-specific outcome to record (none were ever identified),
    // but the run as a whole still gets a terminal status below instead
    // of being left `running` forever.
    anyFailure = true;
  }

  // AC44 (2026-09-23, docs/decisions.md): `failed` wins whenever any
  // connection failed, exactly as before. Otherwise, a run that considered
  // zero connections or had every one refused by the access budget — so
  // `successfulConnectionIds` is empty — is `nothing_synced`, never
  // `completed`. A run with at least one success and another refused by
  // the budget is still `completed` (deliberately; see the decision
  // entry's "not covered" note).
  const status: "completed" | "failed" | "nothing_synced" = anyFailure
    ? "failed"
    : successfulConnectionIds.length === 0
      ? "nothing_synced"
      : "completed";
  await ports.finishRun({ runId, status, pagesFetched, connectionOutcomes, accessCount: accessesClaimed });

  return { runId, status, pagesFetched, connectionOutcomes, accessesClaimed, successfulConnectionIds };
}
