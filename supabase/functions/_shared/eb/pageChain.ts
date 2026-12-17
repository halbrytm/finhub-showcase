/**
 * Follows one account's transaction page chain to its end (AC29), storing
 * each page before deriving anything from it (AC4), and reporting exactly
 * what a caller needs to resume a broken chain (AC40) or to record a run
 * that hit the safety ceiling (D1.4-H) as a failure rather than a
 * completion.
 *
 * Dependency-free, per AGENTS.md and the step 1.4 "Shape" section: takes
 * its I/O as two injected functions and makes no `fetch` call and no
 * database call itself. `supabase/functions/sync/index.ts` supplies the
 * real implementations.
 *
 * Page indices are 0-based and are the page's position within THIS run's
 * loop for this account (D1.4-E) — they do not carry over from a previous
 * run's partial chain, and there is no uniqueness constraint on them.
 */
import { isPageWhollyOlderThan, parseContinuationKey } from "./transactions.ts";

/** The spike's own ceiling (spike/eb/eb.py:841-843): a bank that never
 * stops returning a continuation key would otherwise be an infinite loop
 * inside a function with a wall-clock limit. */
export const MAX_PAGES_PER_ACCOUNT = 500;

/**
 * `body`/`httpStatus` are present whenever the bank actually answered —
 * even a refusal — because AC4 says "any response", not only a successful
 * one. Both are absent only for a transport failure (no response reached
 * this process at all): there is nothing to store for that case. `body` on
 * the `ok: true` branch is always the parsed JSON; on a failure it is
 * whatever a real implementation could still read — parsed JSON if the
 * body happened to parse, or a `{ raw_text, truncated }` wrapper otherwise
 * (see rawResponseText.ts) — never re-derived or acted on beyond storing
 * it (AC28: no continuation key is ever read from a failed page).
 */
export type FetchPageResult =
  | { ok: true; body: unknown; httpStatus?: number }
  | { ok: false; errorCode: string; body?: unknown; httpStatus?: number };

export type StorePageResult = { ok: true } | { ok: false; errorCode: string };

/**
 * Step 2.1 round 1, AC30: a `storePage` port implementation may throw
 * *after* its raw row has already been durably inserted — the known case
 * is a normalisation step that runs once the raw insert has committed and
 * then fails (e.g. an unknown bank's mapper, `mapperFor` in
 * `../normalise/mapper.ts`). A plain throw there loses that page's count
 * entirely, because the caller never reaches the `stored.ok` check it
 * would otherwise use to increment `pagesFetched` (the exact gap step 1.7
 * recorded and D3 of step 2.1 made reachable in a real run).
 *
 * A real `storePage` implementation that hits this shape throws this
 * class instead of letting the underlying error propagate bare, wrapping
 * it as `cause` so nothing about the original error is lost. This module
 * does not catch it — `runAccountPageChain` below still lets it propagate
 * exactly like any other thrown error from `storePage`, unchanged; only
 * `supabase/functions/_shared/eb/syncRun.ts`'s own wrapping of this port
 * inspects it, to count the page before rethrowing so the connection still
 * fails exactly as it already does for any other thrown error
 * (AC19/D1.7-D). AC40's resume state is unaffected either way: a chain
 * that throws here already never reaches `recordProgress` for this page,
 * before or after this change.
 */
export class RawPageStoredError extends Error {
  constructor(cause: unknown) {
    super("storePage: raw page was stored before this failure", { cause });
  }
}

/**
 * Step 4.4, AC61: thrown by `supabase/functions/sync/index.ts`'s
 * `normaliseAndUpsertPage` when a stored page cannot be resolved to an
 * account of its own connection — its endpoint does not parse to an
 * account uid, or no matching `accounts` row exists (including a lookup
 * error). Before this step both cases silently returned 0 (nothing
 * normalised, nothing recorded as wrong); AC61 requires the page to still
 * count as fetched (it is already durable, AC4) while the connection is
 * failed with an error code distinct from every other one this sync
 * produces.
 *
 * Thrown from inside the same `try` `normaliseAndUpsertPage`'s caller
 * (`storeRawPayload`) already wraps as `RawPageStoredError` — so this
 * class travels as that wrapper's `cause`, not as a bare throw — which is
 * what lets `runSync`'s per-connection catch (`syncRun.ts`) recover
 * `errorCode` and `endpoint` below off the wrapped cause instead of the
 * fixed `"unexpected_error"` / `"unknown"` every other thrown failure still
 * falls back to. `errorCode` and `endpoint` are the only things ever read
 * off this class beyond `catch` matching itself. The endpoint is the same
 * value that already goes into `raw_payloads.endpoint` and
 * `bank_connections.last_error`, so AC28 admits it; the message is never
 * persisted from it.
 */
export class UnresolvableAccountError extends Error {
  readonly errorCode = "unresolvable_account";
  readonly endpoint: string;
  constructor(message: string, endpoint: string) {
    super(message);
    this.endpoint = endpoint;
  }
}

export interface PageChainPorts {
  fetchPage(params: {
    accountUid: string;
    dateFrom: string;
    continuationKey: string | null;
  }): Promise<FetchPageResult>;
  /** Persists page `pageIndex`'s body verbatim, tagged with the response's
   * real HTTP status. Called, and awaited to completion, BEFORE the chain
   * reads that page's continuation key — the ordering AC4 requires. Called
   * for a failed page too, whenever the bank actually responded (AC4: "any
   * response"), with the same pageIndex and the response it sent instead of
   * a page of transactions. */
  storePage(params: { pageIndex: number; payload: unknown; httpStatus: number }): Promise<StorePageResult>;
  /**
   * Persists the resume point the chain has reached so far. Called once per
   * page that was durably stored and still has a next page to fetch —
   * always AFTER that page's `storePage` has resolved and its continuation
   * key has been parsed, so AC4's ordering still holds: nothing about a
   * page is acted on, including recording it as reached, before its raw
   * row exists.
   *
   * Without this, AC40's "the continuation key it had reached" was only
   * durable for a failure the chain *handles* and returns from cleanly — a
   * non-2xx, a store failure, the page ceiling. It was not durable against
   * the worker process simply being killed mid-chain (a wall-clock limit,
   * a crash): nothing had been written, so the next run restarted from
   * page 0, re-fetching and re-storing pages already on disk and spending
   * another of the four daily PSD2 accesses on a chain that can then never
   * finish. Writing progress after every page, not only at the end, is
   * what makes "reached" mean reached.
   */
  recordProgress(params: { continuationKey: string; dateFrom: string }): Promise<void>;
}

export interface PageChainParams {
  accountUid: string;
  /** The `date_from` to send with every request in this chain: either a
   * freshly computed window, or the window a previous run's resume state
   * was stored with (D1.4-B — `date_from` and `continuation_key` travel
   * together, because the window moves between runs). */
  dateFrom: string;
  /** null starts the chain from its first page. */
  startContinuationKey: string | null;
  /** Lazur early stop: when true, the chain ends as a natural end (completed,
   * resume state cleared, no error) right after storing a page on which every
   * entry's `booking_date` is strictly earlier than `dateFrom`
   * (`isPageWhollyOlderThan`). Omitted or false = today's behaviour: only a
   * missing continuation key ends the chain. Turned on for the booked chain of
   * an Lazur connection only (syncRun.ts). */
  stopWhenPageWhollyOlder?: boolean;
}

export interface PageChainOutcome {
  pagesFetched: number;
  /** True only when the chain reached its natural end — a response with no
   * continuation key — without hitting the page ceiling or any fetch/store
   * failure. */
  completed: boolean;
  /** What to persist on accounts.resume_continuation_key (D1.4-B). Null
   * exactly when there is nothing meaningful to resume from yet — a chain
   * that never got a single page durably stored, in this run or a previous
   * one. */
  resumeContinuationKey: string | null;
  /** What to persist on accounts.resume_date_from (D1.4-B). Null exactly
   * when resumeContinuationKey is null; the two are always set or cleared
   * together (enforced in the schema by
   * accounts_resume_state_paired). */
  resumeDateFrom: string | null;
  /** Set only when completed is false. One of the fixed codes this module
   * and its caller produce, or a fixed code the caller's ports produce —
   * never a response body, a header, or anything from the bank (AC28). */
  errorCode: string | null;
}

export async function runAccountPageChain(
  ports: PageChainPorts,
  params: PageChainParams,
): Promise<PageChainOutcome> {
  let continuationKey = params.startContinuationKey;
  // The continuation key a later run could resume from if this run fails
  // right now — starts as whatever the caller already had (D1.4-B), and
  // only ever advances past a page whose raw row is durably stored.
  let lastKnownKey = params.startContinuationKey;
  let pagesFetched = 0;

  for (let pageIndex = 0; ; pageIndex++) {
    if (pagesFetched >= MAX_PAGES_PER_ACCOUNT) {
      // D1.4-H: a run stopped by the ceiling must not look like a
      // completed chain and must not clear the resume key.
      return {
        pagesFetched,
        completed: false,
        resumeContinuationKey: lastKnownKey,
        resumeDateFrom: lastKnownKey === null ? null : params.dateFrom,
        errorCode: "page_limit_exceeded",
      };
    }

    const fetched = await ports.fetchPage({
      accountUid: params.accountUid,
      dateFrom: params.dateFrom,
      continuationKey,
    });
    if (!fetched.ok) {
      // AC4 says "any response", not only a successful one: a refusal the
      // bank actually sent is stored too, under the page it was attempted
      // at, and is the operational record of *why* a connection is
      // failing once no one is watching a six-hourly job. Only a
      // transport failure (fetched.body undefined — no response ever
      // reached this process) has nothing to persist. Either way, this
      // page never counts toward pagesFetched and its continuation key
      // (if the body even parsed enough to have one) is never read —
      // there is nothing left to derive from a page that failed.
      if (fetched.body !== undefined) {
        // Best-effort: if this secondary write itself fails, the
        // original bank failure (fetched.errorCode) is still what gets
        // reported and resumed from — a failure to log a failure must not
        // replace the failure itself.
        await ports.storePage({
          pageIndex,
          payload: fetched.body,
          // A real fetchPage implementation always pairs a body with the
          // real HTTP status; 0 only appears here for a test double that
          // omits it and never reaches a real database row.
          httpStatus: fetched.httpStatus ?? 0,
        });
      }
      // #55: the stored key's very first use was refused with a client error
      // that is not a rate limit — the key is dead (expired or invalidated).
      // Clear the resume state so the next run starts this account from its
      // normal window instead of replaying the dead key forever. A 429 or a
      // 5xx is transient and keeps the key. `fetched` is the final result of
      // the page's fetch: a `network_error` retry (#264, syncRun.ts) happens
      // before this point, so a retry's 4xx clears the key as a first
      // attempt's would, and a retry's `network_error` keeps it.
      const deadResumeKey =
        pagesFetched === 0 &&
        params.startContinuationKey !== null &&
        /^http_4\d\d$/.test(fetched.errorCode) &&
        fetched.errorCode !== "http_429";
      return {
        pagesFetched,
        completed: false,
        resumeContinuationKey: deadResumeKey ? null : lastKnownKey,
        resumeDateFrom: deadResumeKey || lastKnownKey === null ? null : params.dateFrom,
        errorCode: fetched.errorCode,
      };
    }

    // AC4: the raw row is written, and that write is awaited to
    // completion, before parseContinuationKey ever runs on this page's
    // body. If storePage fails, this page's continuation key is never
    // followed and lastKnownKey stays at whatever the previous page (if
    // any) established.
    const stored = await ports.storePage({
      pageIndex,
      payload: fetched.body,
      httpStatus: fetched.httpStatus ?? 0,
    });
    if (!stored.ok) {
      return {
        pagesFetched,
        completed: false,
        resumeContinuationKey: lastKnownKey,
        resumeDateFrom: lastKnownKey === null ? null : params.dateFrom,
        errorCode: stored.errorCode,
      };
    }

    pagesFetched++;
    const nextKey = parseContinuationKey(fetched.body);
    // Lazur early stop: decided only after this page is stored (AC4), and
    // reported exactly as a natural end — the bank's own continuation key is
    // deliberately left unfollowed and the resume state cleared.
    const stopsEarly =
      params.stopWhenPageWhollyOlder === true && isPageWhollyOlderThan(fetched.body, params.dateFrom);
    if (nextKey === null || stopsEarly) {
      // AC29: a response with none ends the chain. AC40's counterpart: a
      // completed chain clears any resume state a previous run left. The
      // caller (syncRun.ts) does this clearing write once the chain
      // returns; there is nothing left to make durable mid-chain here.
      return {
        pagesFetched,
        completed: true,
        resumeContinuationKey: null,
        resumeDateFrom: null,
        errorCode: null,
      };
    }
    lastKnownKey = nextKey;
    continuationKey = nextKey;

    // Durable the instant this page's key is known — BEFORE the next
    // network call, which is the point a killed worker would otherwise
    // lose everything since the chain started (see PageChainPorts.recordProgress).
    await ports.recordProgress({ continuationKey: nextKey, dateFrom: params.dateFrom });
  }
}
