/**
 * Freshness, per bank and overall (step 1.1 of .ai/specs/2026-09-29-job3-trust-the-data.md, §4.1;
 * AC1, AC9 and AC14 as rules). The screens that show it are later steps (1.3, 2.1, 2.2).
 *
 * The rules, in the spec's words, and how this file reads them:
 *
 *   - One connection per institution counts: the newest by creation that is not `rejected` (else
 *     the newest rejected one). Other rows of the same institution are ignored by every rule (AC14). `newestConnectionPerInstitution` picks it, and
 *     `evaluateHealth` only ever looks at what it returns.
 *   - A bank is stale when its connection (the newest for the institution, whatever its status) has
 *     a `last_successful_sync_at` that is null or older than 13 hours. `expired` and `rejected`
 *     connections go stale too (owner, 2026-10-01). "Older than" is strict: at exactly 13 hours it
 *     is not stale yet.
 *   - The schedule is dead when no `sync_runs` row has started in the last 13 hours. The same
 *     strictness: a run that started exactly 13 hours ago still counts. The run's `status` is not
 *     read at all: a run stuck `running` has started, so the schedule is not dead (spec §8).
 *   - A bank is failing when its connection has a `last_error` and is not stale. Read literally:
 *     the connection's `status` is not part of the rule.
 *   - A stale bank with no `last_error` (never synced, or skipped by the access budget) gets the
 *     class "brak udanej synchronizacji". A stale or failing bank with one gets the class of that
 *     error (`errorClass.ts`). A bank that is neither has no class.
 *   - Alarm = the schedule is dead, or any bank is stale.
 *
 * Every age is elapsed time against `now`, which the caller passes from the server's clock. The
 * threshold is one constant, `STALE_AFTER_HOURS` (spec §10: "one constant to change").
 *
 * What this file deliberately does not do: render any banner or card text, pick a rounding for "{H}
 * h" (it returns the exact age and the screen chooses), decide dismissals, or work out the sync
 * card's colour. Those are the screens' steps; each reads the flags below.
 *
 * Dependency-free with no I/O (AGENTS.md, "Domain logic goes in supabase/functions/_shared/").
 *
 * Open, not decided here: "the newest by creation" needs a creation instant, and `bank_connections`
 * has no such column today (`20260918210515_initial_schema.sql`, lines 18-31; no later migration
 * adds one). `ConnectionRecord.createdAt` is therefore a required input, and where the caller gets
 * it from is a decision for the step that reads the table.
 */

import {
  consentDaysLeft,
  consentLevel,
  type ConnectionStatus,
  type ConsentLevel,
} from "./consentLevel.ts";
import { ERROR_CLASS, errorClassOf, type ErrorClass } from "./errorClass.ts";
import { MS_PER_HOUR, toMillis, type Timestamp } from "./time.ts";

/** A bank is stale, and the schedule dead, beyond this many hours (owner, 2026-09-30; spec S2). */
export const STALE_AFTER_HOURS = 13;

export const STALE_AFTER_MS = STALE_AFTER_HOURS * MS_PER_HOUR;

/** A `bank_connections` row, as far as the health rules read it. */
export interface ConnectionRecord {
  /** `bank_connections.id`. */
  id: string;
  /** `bank_connections.institution_name`: connections with the same name are one institution. */
  institutionName: string;
  /** When the connection was created. See the file header: no column holds this yet. */
  createdAt: Timestamp;
  /** `bank_connections.status`. */
  status: ConnectionStatus;
  /** `bank_connections.consent_valid_until`. */
  consentValidUntil: Timestamp;
  /** `bank_connections.last_successful_sync_at`; `null` when it never synced. */
  lastSuccessfulSyncAt: Timestamp | null;
  /** `bank_connections.last_error`, stored as `"{code} {endpoint}"`; `null` when there is none. */
  lastError: string | null;
}

/** A `sync_runs` row, as far as the dead-schedule rule reads it: only when it started. */
export interface RunRecord {
  /** `sync_runs.started_at`. */
  startedAt: Timestamp;
}

/**
 * The connection that counts for each institution (§4.1, owner 2026-10-02, board #37): the newest
 * by `createdAt` that is not `rejected`; only when every connection of the institution is
 * `rejected` does the newest rejected one count. The result keeps the input's order. Two
 * connections with the same `createdAt` are told apart by `id`, only so that the answer does not
 * depend on the order the rows arrived in. A row without a `status` is treated as not rejected.
 */
export function newestConnectionPerInstitution<
  T extends Pick<ConnectionRecord, "id" | "institutionName" | "createdAt"> & {
    status?: ConnectionStatus;
  },
>(connections: readonly T[]): T[] {
  const newest = new Map<
    string,
    { index: number; rejected: boolean; createdMs: number; id: string }
  >();
  connections.forEach((connection, index) => {
    const createdMs = toMillis(connection.createdAt, `createdAt of connection ${connection.id}`);
    const rejected = connection.status === "rejected";
    const current = newest.get(connection.institutionName);
    const better =
      current === undefined ||
      (current.rejected && !rejected) ||
      (current.rejected === rejected &&
        (createdMs > current.createdMs || (createdMs === current.createdMs && connection.id > current.id)));
    if (better) newest.set(connection.institutionName, { index, rejected, createdMs, id: connection.id });
  });
  const kept = new Set([...newest.values()].map((entry) => entry.index));
  return connections.filter((_, index) => kept.has(index));
}

/**
 * Milliseconds since the connection's last successful sync, or `null` when it never had one. The
 * sync records a run's *start* here (AC16 of the sync spec), so this is the age of the data.
 */
export function syncAgeMs(
  connection: Pick<ConnectionRecord, "lastSuccessfulSyncAt">,
  now: Date,
): number | null {
  if (connection.lastSuccessfulSyncAt === null) return null;
  return (
    toMillis(now, "now") - toMillis(connection.lastSuccessfulSyncAt, "last_successful_sync_at")
  );
}

/** A bank is stale: never synced or last synced more than 13 hours ago, whatever its status. */
export function isBankStale(
  connection: Pick<ConnectionRecord, "lastSuccessfulSyncAt">,
  now: Date,
): boolean {
  const age = syncAgeMs(connection, now);
  return age === null || age > STALE_AFTER_MS;
}

/** What the rules say about the one connection that counts for a bank. */
export interface BankHealth {
  connectionId: string;
  institutionName: string;
  status: ConnectionStatus;
  stale: boolean;
  /** Has a stored error and is not stale. */
  failing: boolean;
  /** Elapsed ms since the last successful sync; `null` when it never had one. */
  ageMs: number | null;
  /** Set when the bank is stale or failing; `null` otherwise. */
  errorClass: ErrorClass | null;
  /** Whole Warsaw calendar days to the consent date (0 on the day, negative once past). */
  consentDays: number;
  /** `null` when the consent is more than 14 days away and the status is `active`. */
  consentLevel: ConsentLevel | null;
}

/** The rules applied to one connection. The caller has already picked the one that counts. */
export function bankHealth(connection: ConnectionRecord, now: Date): BankHealth {
  const stale = isBankStale(connection, now);
  const failing = connection.lastError !== null && !stale;

  // A bank with a stored error is always stale or failing, so the error's class covers both. A
  // stale bank with no stored error has nothing to classify: it never synced, or was skipped.
  const errorClass: ErrorClass | null =
    connection.lastError !== null
      ? errorClassOf(connection.lastError)
      : stale
        ? ERROR_CLASS.NO_SUCCESSFUL_SYNC
        : null;

  return {
    connectionId: connection.id,
    institutionName: connection.institutionName,
    status: connection.status,
    stale,
    failing,
    ageMs: syncAgeMs(connection, now),
    errorClass,
    consentDays: consentDaysLeft(connection.consentValidUntil, now),
    consentLevel: consentLevel(connection, now),
  };
}

/** What the rules say about the schedule. */
export interface ScheduleHealth {
  /** No run has started in the last 13 hours. */
  dead: boolean;
  /**
   * Elapsed ms since the newest run started; `null` when no run exists at all ("Synchronizacja
   * jeszcze nie ruszyła", as against "Synchronizacja nie działa od {H} h").
   */
  ageMs: number | null;
}

/** The schedule is dead when no run has started in the last 13 hours. The run's status is ignored. */
export function scheduleHealth(runs: readonly RunRecord[], now: Date): ScheduleHealth {
  let newestStart: number | null = null;
  for (const run of runs) {
    const started = toMillis(run.startedAt, "started_at");
    if (newestStart === null || started > newestStart) newestStart = started;
  }
  if (newestStart === null) return { dead: true, ageMs: null };
  const ageMs = toMillis(now, "now") - newestStart;
  return { dead: ageMs > STALE_AFTER_MS, ageMs };
}

/** The whole picture: every bank that counts, the schedule, and the overall flags. */
export interface Health {
  /** One entry per institution, for its newest connection, in the input's order. */
  banks: BankHealth[];
  schedule: ScheduleHealth;
  anyStale: boolean;
  anyFailing: boolean;
  /** The schedule is dead, or any bank is stale. */
  alarm: boolean;
}

/**
 * Every rule of spec §4.1 over the connections and runs given. Only the newest connection of each
 * institution is looked at (AC14): an older `expired` or `rejected` row contributes nothing.
 */
export function evaluateHealth(input: {
  connections: readonly ConnectionRecord[];
  runs: readonly RunRecord[];
  now: Date;
}): Health {
  const banks = newestConnectionPerInstitution(input.connections).map((connection) =>
    bankHealth(connection, input.now),
  );
  const schedule = scheduleHealth(input.runs, input.now);
  const anyStale = banks.some((bank) => bank.stale);
  const anyFailing = banks.some((bank) => bank.failing);
  return { banks, schedule, anyStale, anyFailing, alarm: schedule.dead || anyStale };
}
