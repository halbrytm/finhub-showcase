/**
 * The scheduled check (#150 P4; spec .ai/specs/2026-10-24-push-notifications.md §4.2, §7, AC11–AC14,
 * AC17, AC18, AC21; brief .ai/review/push-p4-impl.md): what `supabase/functions/notify-checks/` runs a
 * few minutes after each scheduled sync (07:00, 13:00, 20:00 Europe/Warsaw; the pg_cron job of
 * 20261025160000). The reads and the sends are ports (the Edge Function supplies them), the decisions
 * are `decide.ts`'s (`decideScheduledChecks`) and the sending order is `deliver.ts`'s; this file only
 * puts them in order:
 *
 *   1. AC21: the global switch first. Off → nothing is read and nothing is sent.
 *   2. The delivery configuration (the VAPID key and contact). Missing or invalid → logged, nothing is
 *      read, claimed or sent: a claimed occurrence that could not be sent would never be sent.
 *   3. The reads: members with their effective settings, connections, the newest run, the newest
 *      backup, and the rows the sync banners are read from (AC23 of sync errors told apart: a bank
 *      with a failure or limit banner gets no stale-bank push); and only at the evening check (the one after 20:00) the daily digest's rows, their hold
 *      take-overs and the previous month's closing-checklist inputs — every input Miesiąc's checklist
 *      reads (`monthChecklist`): the month's listed rows (uncategorised, pending holds, gaps), the
 *      manual items, the uploaded accounts and the gap ids (`gapIdsFrom`).
 *   4. `decideScheduledChecks`, then `deliver`.
 *
 * Every failure is caught, logged by name and returned in the summary; `runScheduledChecks` never
 * throws, so the function always answers and the schedule never breaks (AC20's spirit).
 *
 * Dependency-free with no I/O of its own (AGENTS.md, Conventions).
 */
import type { ConnectionRecord, RunRecord } from "../health/freshness.ts";
import { SYNC_ACCESS_HOURS_READ, type SyncReadingRows } from "../health/syncReadings.ts";
import { MS_PER_HOUR, type Timestamp } from "../health/time.ts";
import type { HoldMatch } from "../holds/match.ts";
import type { ChecklistManualItem, ChecklistUploadedAccount } from "../month/checklist.ts";
import { gapIdsFrom } from "../pairs/gaps.ts";
import {
  countUncategorisedRows,
  decideScheduledChecks,
  previousEveningRunRange,
  previousMonthOf,
  type BackupRecord,
  type DailyRow,
  type MonthReadyInputs,
  type Notification,
  type SpendRow,
} from "./decide.ts";
import {
  deliver,
  DeliveryConfigError,
  type DeliveryConfig,
  type DeliveryPorts,
  type DeliveryTally,
} from "./deliver.ts";
import type { Member } from "./settings.ts";

/**
 * How far back the daily digest's rows are read: a superset of "since 20:00 the previous day"
 * (§4.2), which is at most about 28 hours before any evening check. The exact window is applied by
 * `decideNewRowsDaily` (`insertedSinceDailyCutoff`), not by this bound.
 */
export const DAILY_READ_BACK_MS = 48 * 60 * 60 * 1000;

/**
 * One of the month's listed rows (Miesiąc's: visible — booked, or a card hold still pending — and
 * dated in the month by `transaction_date_resolved`), with what the checklist counts read: the
 * uncategorised count (`countUncategorisedRows`), the pending holds and the gaps.
 */
export type ChecklistMonthRow = Pick<
  SpendRow,
  "id" | "categoryId" | "categoryIsOwnTransfer" | "excludedFromTotals" | "paired" | "categoryOutsideTotals"
> & {
  /** `hold_state = 'pending'`. */
  pending: boolean;
};

/** What `gapIdsFrom` needs, as the app's `src/lib/pairs/gaps.ts` gathers it. */
export type GapInputs = Parameters<typeof gapIdsFrom>[0];

export interface ScheduledCheckPorts extends DeliveryPorts {
  /** The delivery configuration; throws when it is missing or invalid (`deliveryConfigFrom`). */
  deliveryConfig(): Promise<DeliveryConfig>;
  /** Every household member with their effective settings (`notification_settings_effective()`). */
  readMembers(): Promise<Member[]>;
  /** Every `bank_connections` row, any status. */
  readConnections(): Promise<ConnectionRecord[]>;
  /** The newest `sync_runs` row by `started_at`, or none. */
  readNewestRun(): Promise<RunRecord[]>;
  /**
   * What the sync banners are read from (sync errors told apart, §4.9, AC23): the newest
   * `SYNC_RUNS_READ` `sync_runs` with their `connection_outcomes` (ordered by `started_at`
   * descending, then `id`), every account with a connection, and the `connection_accesses` with
   * `accessed_at` at or after `accessesSince`.
   */
  readSyncReadingRows(accessesSince: Date): Promise<SyncReadingRows>;
  /** Latest `sync_runs` start in [since, toExclusive), even when it never finished (#181). */
  readLatestEveningRun(since: Date, toExclusive: Date): Promise<{ finishedAt: Timestamp | null } | null>;
  /** The newest `backups` row by `ran_at`, or none. */
  readNewestBackup(): Promise<BackupRecord[]>;
  /**
   * Bank rows (`origin = 'bank'`) with `inserted_at` at or after `since`, any status — with the
   * „bez kategorii” flags (`excludedFromTotals`, `paired`; #149 P3 round 2, `decide.ts`).
   */
  readBankRowsInsertedSince(since: Date): Promise<DailyRow[]>;
  /** The holds whose `paired_with` is one of `bookedIds`, as hold carry pairings. */
  readTakeOvers(bookedIds: readonly string[]): Promise<HoldMatch[]>;
  /** The month's listed rows (see `ChecklistMonthRow`). */
  readMonthRows(month: string): Promise<ChecklistMonthRow[]>;
  /** The active manual items, each with its newest „Stan na”. */
  readManualItems(): Promise<ChecklistManualItem[]>;
  /** The uploaded accounts that have uploads, with their „dane do” (`dataThroughOf`). */
  readUploadedAccounts(): Promise<ChecklistUploadedAccount[]>;
  /** The gap rule's inputs, over all months. */
  readGapInputs(): Promise<GapInputs>;
  /** Whether a `closed_months` row exists for the month. */
  isMonthClosed(month: string): Promise<boolean>;
}

/** The request body the pg_cron job sends: `{"evening": true}` at the check after 20:00. */
export type CheckRequest = { ok: true; evening: boolean } | { ok: false };

/**
 * `{"evening": <boolean>}`; an empty body, or an object without `evening`, is a daytime check.
 * Anything else — not JSON, not an object, `evening` not a boolean — is refused, so a malformed call
 * never runs the evening kinds by accident.
 */
export function parseCheckRequestBody(text: string): CheckRequest {
  const trimmed = text.trim();
  if (trimmed === "") return { ok: true, evening: false };
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return { ok: false };
  const evening = (parsed as Record<string, unknown>)["evening"];
  if (evening === undefined) return { ok: true, evening: false };
  if (typeof evening !== "boolean") return { ok: false };
  return { ok: true, evening };
}

export type CheckSummary =
  | { outcome: "switched_off" }
  | { outcome: "misconfigured" }
  | { outcome: "failed"; stage: "read" | "decide" }
  | { outcome: "delivered"; evening: boolean; tally: DeliveryTally };

/** One scheduled check (see the file header). Never throws. */
export async function runScheduledChecks(
  request: { evening: boolean },
  ports: ScheduledCheckPorts,
): Promise<CheckSummary> {
  try {
    if (!(await ports.notificationsEnabled())) {
      ports.log("notify-checks: switched off");
      return { outcome: "switched_off" };
    }
  } catch {
    ports.log("notify-checks: switch not readable");
    return { outcome: "failed", stage: "read" };
  }

  let config: DeliveryConfig;
  try {
    config = await ports.deliveryConfig();
  } catch (error) {
    // A DeliveryConfigError names the missing variable, never its value; anything else is not echoed.
    ports.log("notify-checks: misconfigured", {
      reason: error instanceof DeliveryConfigError ? error.message : "unknown",
    });
    return { outcome: "misconfigured" };
  }

  const now = ports.now();
  let inputs: Parameters<typeof decideScheduledChecks>[0];
  try {
    const [members, connections, runs, backups, sync, evening] = await Promise.all([
      ports.readMembers(),
      ports.readConnections(),
      ports.readNewestRun(),
      ports.readNewestBackup(),
      ports.readSyncReadingRows(new Date(now.getTime() - SYNC_ACCESS_HOURS_READ * MS_PER_HOUR)),
      request.evening ? readEveningInputs(ports, now) : Promise.resolve(null),
    ]);
    inputs = {
      now,
      members,
      connections,
      runs,
      backups,
      sync,
      evening:
        evening === null
          ? null
          : {
              dailyRows: evening.dailyRows,
              previousEveningFinishedAt: evening.previousEveningFinishedAt,
              dailyTakeOvers: evening.dailyTakeOvers,
              previous: { ...evening.previous, connections },
            },
    };
  } catch {
    ports.log("notify-checks: read failed");
    return { outcome: "failed", stage: "read" };
  }

  let notifications: Notification[];
  try {
    notifications = decideScheduledChecks(inputs);
  } catch {
    ports.log("notify-checks: decision failed");
    return { outcome: "failed", stage: "decide" };
  }

  const tally = await deliver(notifications, ports, config);
  ports.log("notify-checks: done", { evening: request.evening, ...tally });
  return { outcome: "delivered", evening: request.evening, tally };
}

async function readEveningInputs(
  ports: ScheduledCheckPorts,
  now: Date,
): Promise<{
  previousEveningFinishedAt: Timestamp | null;
  dailyRows: DailyRow[];
  dailyTakeOvers: HoldMatch[];
  previous: Omit<MonthReadyInputs, "connections">;
}> {
  const month = previousMonthOf(now);
  const { since, toExclusive } = previousEveningRunRange(now);
  const [eveningRun, dailyRows, monthRows, manualItems, uploadedAccounts, gapInputs, closed] = await Promise.all([
    ports.readLatestEveningRun(since, toExclusive),
    ports.readBankRowsInsertedSince(new Date(now.getTime() - DAILY_READ_BACK_MS)),
    ports.readMonthRows(month),
    ports.readManualItems(),
    ports.readUploadedAccounts(),
    ports.readGapInputs(),
    ports.isMonthClosed(month),
  ]);
  const dailyTakeOvers = dailyRows.length === 0 ? [] : await ports.readTakeOvers(dailyRows.map((row) => row.id));
  const gapIds = gapIdsFrom(gapInputs);
  return {
    previousEveningFinishedAt: eveningRun?.finishedAt ?? null,
    dailyRows,
    dailyTakeOvers,
    previous: {
      uncategorisedCount: countUncategorisedRows(monthRows),
      pendingHoldCount: monthRows.filter((row) => row.pending).length,
      manualItems,
      uploadedAccounts,
      gapCount: monthRows.filter((row) => gapIds.has(row.id)).length,
      closed,
    },
  };
}
