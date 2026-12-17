/**
 * A push after every failed run, from the sync (sync errors told apart,
 * .ai/specs/2026-11-06-sync-errors-told-apart.md, §4.9 and AC20–AC23, AC31; push spec
 * .ai/specs/2026-10-24-push-notifications.md §4.2 (b), AC12, AC20; task SE3). What
 * `supabase/functions/sync/index.ts` runs once a run has finished and recorded everything it does.
 *
 * The rules are not restated here. Which banner a bank has, its title, cause, N and tier sentence are
 * `evaluateBankSync`'s (`health/syncBanner.ts`), read through `bankSyncContexts`; the body is the
 * banner's own words without „Kolejna próba” (`detailLine` with no `next`); delivery — the "once"
 * claim, the per-send re-checks and the answer handling — is `deliver.ts`'s.
 *
 *   decide: for each counted connection whose reading is a **failure** banner and whose newest run
 *           that worked on it **is this run** → one notification per member with (b) on (AC20, AC21).
 *           A limit banner, a budget skip, a recovery, or a run that did not work on the bank → none
 *           (AC22). A run that failed before reaching any connection worked on every active,
 *           unexpired counted connection (`readRunForConnection`), so each gets one (AC31).
 *   step:   reads → decide → (only when something is to be sent) the global switch, the delivery
 *           configuration, `deliver`. A send that fails is logged and never retried, and the step never
 *           throws (push AC20: the run is already recorded and nothing here writes to it).
 *
 * Dependency-free with no I/O of its own (AGENTS.md, Conventions).
 */
import { scheduleHealth, type ConnectionRecord } from "../health/freshness.ts";
import { detailLine, type SyncBanner } from "../health/syncBanner.ts";
import {
  bankSyncContexts,
  newestWorkedRun,
  SYNC_ACCESS_HOURS_READ,
  type ConnectionAccount,
  type ConnectionAccess,
  type IdentifiedSyncRun,
} from "../health/syncReadings.ts";
import { MS_PER_HOUR } from "../health/time.ts";
import { CONNECTIONS_PATH, type Notification } from "./decide.ts";
import {
  deliver,
  DeliveryConfigError,
  type DeliveryConfig,
  type DeliveryPorts,
  type DeliveryTally,
} from "./deliver.ts";
import { notificationPayload } from "./payload.ts";
import { isKindOn, type Member } from "./settings.ts";

/**
 * §4.9: `{title}. {Cause}[, {N}. nieudana próba z rzędu]. {What to do}` — the banner's own title,
 * cause, N (from 2) and tier sentence, without „Kolejna próba”. Plain spaces: a phone wraps its own
 * notification text.
 */
export function syncFailureBody(banner: Pick<SyncBanner, "title" | "cause" | "streak" | "whatToDo">): string {
  return `${banner.title}. ${detailLine(banner.cause, banner.streak, null, banner.whatToDo)}`;
}

/** §4.9's occurrence key: the run and the connection. Never an amount or a merchant (push spec §6). */
export function syncFailureKey(runId: string, connectionId: string): string {
  return `${runId}:${connectionId}`;
}

/**
 * The pushes one finished run calls for, before the "once" guard: per bank whose failure banner is
 * about this run, one for every member with (b) on (kind (b) `broken`, path Połączenia).
 * `runs` are the newest finished-or-running runs with their ids, any order; a run that is not among
 * them (so none the banner could be about) sends nothing.
 */
export function decideSyncFailures(input: {
  now: Date;
  /** `sync_runs.id` of the run that just finished. */
  runId: string;
  /** Every `bank_connections` row, any status. */
  connections: readonly ConnectionRecord[];
  runs: readonly IdentifiedSyncRun[];
  accounts: readonly ConnectionAccount[];
  accesses: readonly ConnectionAccess[];
  members: readonly Member[];
}): Notification[] {
  const people = input.members.filter((member) => isKindOn(member.settings, "broken"));
  if (people.length === 0) return [];

  const schedule = scheduleHealth(input.runs, input.now);
  const notifications: Notification[] = [];
  for (const { connection, accounts, reading } of bankSyncContexts({
    now: input.now,
    connections: input.connections,
    runs: input.runs,
    accounts: input.accounts,
    accesses: input.accesses,
    scheduleDead: schedule.dead,
  })) {
    // AC22: only a failure banner; a limit banner, a recovery and the fallbacks send nothing.
    if (reading.kind !== "failure" || reading.banner === null) continue;
    // The banner is about the newest run that worked on the bank: a push for this run only when it is
    // that run (a later run, manual or scheduled, has already replaced it).
    if (newestWorkedRun(input.runs, connection, accounts)?.id !== input.runId) continue;

    const payload = notificationPayload(syncFailureBody(reading.banner), CONNECTIONS_PATH, "broken");
    const occurrenceKey = syncFailureKey(input.runId, connection.id);
    for (const { userId } of people) {
      notifications.push({ userId, kind: "broken", occurrenceKey, payload });
    }
  }
  return notifications;
}

export interface SyncFailurePorts extends DeliveryPorts {
  /** The delivery configuration; throws when it is missing or invalid (`deliveryConfigFrom`). */
  deliveryConfig(): Promise<DeliveryConfig>;
  /** Every household member with their effective settings (`notification_settings_effective()`). */
  readMembers(): Promise<Member[]>;
  /** Every `bank_connections` row, any status. */
  readConnections(): Promise<ConnectionRecord[]>;
  /**
   * The newest `SYNC_RUNS_READ` `sync_runs` with their `connection_outcomes`, ordered by
   * `started_at` descending, then `id` descending (known-traps 5), including the run that just finished.
   */
  readSyncRuns(): Promise<IdentifiedSyncRun[]>;
  /** Every account with a connection. */
  readConnectionAccounts(): Promise<ConnectionAccount[]>;
  /** The `connection_accesses` with `accessed_at` at or after `since`. */
  readConnectionAccesses(since: Date): Promise<ConnectionAccess[]>;
}

export interface SyncFailureInput {
  /** `sync_runs.id` of the run that just finished. */
  runId: string;
  /** The run's frozen instant: the banners' „dziś”/„wczoraj” are read against it. */
  runAt: Date;
}

export type SyncFailureSummary =
  | { outcome: "nothing_to_send" }
  | { outcome: "switched_off" }
  | { outcome: "misconfigured" }
  | { outcome: "failed"; stage: "read" | "decide" }
  | { outcome: "delivered"; tally: DeliveryTally };

/** The failure pushes of one finished run (see the file header). Never throws. */
export async function notifyAfterSyncFailure(
  input: SyncFailureInput,
  ports: SyncFailurePorts,
): Promise<SyncFailureSummary> {
  try {
    let notifications: Notification[];
    try {
      const since = new Date(input.runAt.getTime() - SYNC_ACCESS_HOURS_READ * MS_PER_HOUR);
      const [members, connections, runs, accounts, accesses] = await Promise.all([
        ports.readMembers(),
        ports.readConnections(),
        ports.readSyncRuns(),
        ports.readConnectionAccounts(),
        ports.readConnectionAccesses(since),
      ]);
      try {
        notifications = decideSyncFailures({
          now: input.runAt,
          runId: input.runId,
          connections,
          runs,
          accounts,
          accesses,
          members,
        });
      } catch {
        ports.log("sync failure notify: decision failed");
        return { outcome: "failed", stage: "decide" };
      }
    } catch {
      ports.log("sync failure notify: read failed");
      return { outcome: "failed", stage: "read" };
    }
    if (notifications.length === 0) return { outcome: "nothing_to_send" };

    try {
      if (!(await ports.notificationsEnabled())) {
        ports.log("sync failure notify: switched off");
        return { outcome: "switched_off" };
      }
    } catch {
      ports.log("sync failure notify: switch not readable");
      return { outcome: "failed", stage: "read" };
    }

    let config: DeliveryConfig;
    try {
      config = await ports.deliveryConfig();
    } catch (error) {
      // A DeliveryConfigError names the missing variable, never its value; anything else is not echoed.
      ports.log("sync failure notify: misconfigured", {
        reason: error instanceof DeliveryConfigError ? error.message : "unknown",
      });
      return { outcome: "misconfigured" };
    }

    const tally = await deliver(notifications, ports, config);
    ports.log("sync failure notify: done", { ...tally });
    return { outcome: "delivered", tally };
  } catch {
    try {
      ports.log("sync failure notify: failed");
    } catch {
      // A log port that throws must not reach the run either.
    }
    return { outcome: "failed", stage: "read" };
  }
}
