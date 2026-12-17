/**
 * One sync run read for one bank connection: which of its parts arrived (sync errors told apart,
 * .ai/specs/2026-11-06-sync-errors-told-apart.md, §4.1 and §6; task SE1).
 *
 * The facts come from `sync_runs.connection_outcomes` alone (§6): per connection, `failures` (code +
 * endpoint) and `windows` (one per transactions chain attempted), plus the run's status and start.
 * Not `raw_payloads`, not `balances.fetched_at`. The order of calls the reading relies on is
 * `_shared/eb/syncRun.ts`'s, per account: balances (`balancesEndpoint`), then the booked transactions
 * chain (`transactionsEndpoint`, a `windows` entry pushed the instant the chain starts), then, for
 * Lazur, holds (`holdTransactionsEndpoint`) once every account's booked chain has run. A run that
 * stops the connection's work (a 429, the time budget, the per-connection catch) leaves every part
 * it did not reach with no entry at all: those are the "unreached" parts, and they carry the code of
 * the failure that stopped it.
 *
 * What is decided here that the spec leaves to /cto (§6, „/cto confirms the mapping"):
 *   - A part with no evidence either way is unreached (it did not arrive, with the stopper's code)
 *     when the connection's outcome holds a stopper, and absent (not part of this run, e.g. an
 *     account created after the run started) when it holds none.
 *   - A balance arrived when no failure names its endpoint AND the account's transactions step was
 *     reached (a window, or a failure on its transactions endpoint): the balance call comes first,
 *     so a reached transactions step proves it ran.
 *   - Of several failures on one part, the first recorded names the cause.
 *
 * Dependency-free with no I/O (AGENTS.md, "Domain logic goes in supabase/functions/_shared/"). There
 * is no clock: `now` is never read here; a run's own `startedAt` is.
 */

import { balancesEndpoint } from "../eb/balances.ts";
import { isConsentExpired } from "../eb/consent.ts";
import { TIME_BUDGET_ERROR_CODE } from "../eb/deadline.ts";
import { holdTransactionsEndpoint, transactionsEndpoint } from "../eb/transactions.ts";
import { SYNC_HOURS, SYNC_MINUTE, SYNC_TIME_ZONE } from "../schedule/sync.ts";
import { NO_ACCOUNTS_ERROR_CODE } from "./errorClass.ts";
import { toMillis, type Timestamp } from "./time.ts";
import type { ConnectionStatus } from "./consentLevel.ts";

// ---------------------------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------------------------

/** `sync_runs.connection_outcomes[].failures[]`: a fixed code and an endpoint (sync spec AC28, AC60). */
export interface StoredFailure {
  error_code: string;
  endpoint: string;
}

/** `sync_runs.connection_outcomes[].windows[]` (sync spec AC62). Only the endpoint is read. */
export interface StoredWindow {
  endpoint: string;
  date_from?: string;
  resumed?: boolean;
}

/**
 * One entry of `sync_runs.connection_outcomes`, as the jsonb stores it (snake_case). `failures` and
 * `windows` are read as empty when absent, so a row written before they existed reads as "nothing
 * attempted". `holds` is never read: a hold failure other than a 429 is not a part's failure, and a
 * hold 429 is also recorded in `failures` (`syncRun.ts`, the hold stage).
 */
export interface StoredConnectionOutcome {
  connection_id: string;
  pages_fetched?: number;
  failures?: readonly StoredFailure[];
  windows?: readonly StoredWindow[];
  holds?: unknown;
}

/** A `sync_runs` row, as far as the reading goes. `status` is `sync_runs.status` (a check-constrained text). */
export interface SyncRunRecord {
  /** `running`, `completed`, `failed`, `nothing_synced` or `abandoned`. Only `running` is not finished. */
  status: string;
  /** `sync_runs.started_at`. */
  startedAt: Timestamp;
  /** `sync_runs.connection_outcomes`. */
  connectionOutcomes: readonly StoredConnectionOutcome[];
}

/** One account of the connection (`accounts.id`, `eb_account_uid`, `kind`). */
export interface SyncAccount {
  id: string;
  ebAccountUid: string;
  kind: string;
}

/** The counted connection, as far as the reading goes (a subset of `ConnectionRecord`). */
export interface SyncConnection {
  id: string;
  institutionName: string;
  createdAt: Timestamp;
  status: ConnectionStatus;
  consentValidUntil: Timestamp;
  lastSuccessfulSyncAt: Timestamp | null;
}

// ---------------------------------------------------------------------------------------------
// Scheduled or manual
// ---------------------------------------------------------------------------------------------

/**
 * A run is scheduled when its `started_at`, on the Warsaw clock, falls in `[slot, slot + this)` for
 * a slot of `SYNC_HOURS`/`SYNC_MINUTE`; otherwise it is manual (`sync_runs` has no trigger column).
 * The cron fires at the slot and the function takes seconds to start, so five minutes is generous.
 */
export const SCHEDULED_RUN_WINDOW_MINUTES = 5;

const CLOCK_FORMAT = new Intl.DateTimeFormat("en-GB", {
  timeZone: SYNC_TIME_ZONE,
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** Whether a run that started at this instant is a scheduled one. */
export function isScheduledRun(startedAtMs: number): boolean {
  const parts = CLOCK_FORMAT.formatToParts(new Date(startedAtMs));
  const part = (type: string): number => {
    const value = parts.find((entry) => entry.type === type)?.value;
    if (value === undefined) throw new Error(`sync runs: could not read the ${type} of the clock`);
    return Number(value);
  };
  const minuteOfDay = (part("hour") % 24) * 60 + part("minute");
  return SYNC_HOURS.some((hour) => {
    const sinceSlot = minuteOfDay - (hour * 60 + SYNC_MINUTE);
    return sinceSlot >= 0 && sinceSlot < SCHEDULED_RUN_WINDOW_MINUTES;
  });
}

// ---------------------------------------------------------------------------------------------
// The parts of one run
// ---------------------------------------------------------------------------------------------

export type PartKind = "connection" | "transactions" | "balance";

/** A part's key: the connection's own, or one account's transactions or balance. */
export type PartKey = "connection" | `transactions:${string}` | `balance:${string}`;

export function transactionsPartKey(accountId: string): PartKey {
  return `transactions:${accountId}`;
}

export function balancePartKey(accountId: string): PartKey {
  return `balance:${accountId}`;
}

/** A part that is part of the run. `code` is the stored code of the failure that stopped it; `null` when arrived, or when there is none ("none"). */
export interface PartReading {
  key: PartKey;
  kind: PartKind;
  /** `null` for the connection's own part. */
  accountId: string | null;
  arrived: boolean;
  code: string | null;
}

/**
 * What one run was for one connection:
 *   - `ignored`: still `running`, or the connection is not part of the run (it was created after it
 *     started, or the run was restricted to another), or an expiry skip. Changes nothing.
 *   - `budget_skip`: the access budget refused the connection (§4.1): no claim, no bank call.
 *   - `worked`: the run claimed an access or recorded a failure for it (§4.1). `parts` holds every
 *     part that was part of the run. A connection-level failure (`no_accounts`, or a run that failed
 *     before reaching any connection) is one part, the connection's own, never arrived; in every
 *     other run the connection's own part is not listed (it arrived, for N and {when}).
 */
export type RunReading =
  | { type: "ignored" }
  | { type: "budget_skip" }
  | { type: "worked"; parts: readonly PartReading[] };

/** The connection's own part, the way a connection-level failure lists it. */
export const CONNECTION_PART_KEY: PartKey = "connection";

function isStopper(failure: StoredFailure): boolean {
  return (
    failure.error_code === "http_429" ||
    failure.error_code === TIME_BUDGET_ERROR_CODE ||
    failure.endpoint === "unknown"
  );
}

/** Accounts in a fixed order (by id), so that a reading never depends on the order rows arrived in. */
export function sortAccounts(accounts: readonly SyncAccount[]): SyncAccount[] {
  return [...accounts].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * Read one run for one connection. `accounts` are the connection's accounts (any order).
 * Never throws on a malformed outcome: absent arrays read as empty.
 */
export function readRunForConnection(
  run: SyncRunRecord,
  connection: SyncConnection,
  accounts: readonly SyncAccount[],
): RunReading {
  if (run.status === "running") return { type: "ignored" };

  const startedMs = toMillis(run.startedAt, "started_at");
  const consentExpiredAtStart = isConsentExpired(
    new Date(toMillis(connection.consentValidUntil, "consent_valid_until")),
    new Date(startedMs),
  );
  const workable = connection.status === "active" && !consentExpiredAtStart;

  // A run that failed before reaching any connection (`syncRun.ts`, the outer catch) records no
  // outcome at all, and an abandoned run never got to write its outcomes: it worked on every
  // active, unexpired counted connection, and none of its parts arrived.
  if (
    run.connectionOutcomes.length === 0 &&
    (run.status === "failed" || run.status === "abandoned")
  ) {
    return workable ? connectionLevel(null) : { type: "ignored" };
  }

  const outcome = run.connectionOutcomes.find((entry) => entry.connection_id === connection.id);
  if (outcome === undefined) return { type: "ignored" };

  const failures = outcome.failures ?? [];
  const windows = outcome.windows ?? [];

  if (failures.length === 0 && windows.length === 0) {
    // A stored page means an access was claimed (§4.1: worked), even in an outcome written before
    // `windows` existed; with no failure recorded, nothing in it is missing.
    if ((outcome.pages_fetched ?? 0) > 0) return { type: "worked", parts: [] };
    // Nothing attempted: a budget skip, or an expiry skip — only the connection's status and
    // consent tell them apart, and an expiry is never a budget skip (§4.1).
    return workable ? { type: "budget_skip" } : { type: "ignored" };
  }

  const noAccounts = failures.find((failure) => failure.error_code === NO_ACCOUNTS_ERROR_CODE);
  if (noAccounts !== undefined) return connectionLevel(NO_ACCOUNTS_ERROR_CODE);

  const stopper = failures.find(isStopper);
  const parts: PartReading[] = [];

  for (const account of sortAccounts(accounts)) {
    const transactionsPath = transactionsEndpoint(account.ebAccountUid);
    const holdPath = holdTransactionsEndpoint(account.ebAccountUid);
    const balancesPath = balancesEndpoint(account.ebAccountUid);

    // A failure on the transactions endpoint, or a 429 on its hold endpoint (`syncRun.ts` fails the
    // connection on that one only). Any other hold failure is not a part's failure.
    const transactionsFailure = failures.find(
      (failure) =>
        failure.endpoint === transactionsPath ||
        (failure.endpoint === holdPath && failure.error_code === "http_429"),
    );
    const balanceFailure = failures.find((failure) => failure.endpoint === balancesPath);
    const hasWindow = windows.some((window) => window.endpoint === transactionsPath);
    const transactionsReached = hasWindow || transactionsFailure !== undefined;

    if (transactionsFailure !== undefined) {
      parts.push(accountPart("transactions", account.id, false, transactionsFailure.error_code));
    } else if (hasWindow) {
      parts.push(accountPart("transactions", account.id, true, null));
    } else if (stopper !== undefined) {
      parts.push(accountPart("transactions", account.id, false, stopper.error_code));
    }

    if (balanceFailure !== undefined) {
      parts.push(accountPart("balance", account.id, false, balanceFailure.error_code));
    } else if (transactionsReached) {
      parts.push(accountPart("balance", account.id, true, null));
    } else if (stopper !== undefined) {
      parts.push(accountPart("balance", account.id, false, stopper.error_code));
    }
  }

  return { type: "worked", parts };
}

function connectionLevel(code: string | null): RunReading {
  return {
    type: "worked",
    parts: [{ key: CONNECTION_PART_KEY, kind: "connection", accountId: null, arrived: false, code }],
  };
}

function accountPart(
  kind: "transactions" | "balance",
  accountId: string,
  arrived: boolean,
  code: string | null,
): PartReading {
  return {
    key: kind === "transactions" ? transactionsPartKey(accountId) : balancePartKey(accountId),
    kind,
    accountId,
    arrived,
    code,
  };
}

/** Whether a worked run brought every part it had (no connection-level failure, no account part missing). */
export function allPartsArrived(parts: readonly PartReading[]): boolean {
  return parts.every((part) => part.arrived);
}
