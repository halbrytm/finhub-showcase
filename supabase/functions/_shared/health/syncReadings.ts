/**
 * The sync banner of every counted bank, computed from the rows a reader fetched (sync errors told
 * apart, .ai/specs/2026-11-06-sync-errors-told-apart.md, §4.9; task SE3). The two senders of push (b) —
 * the sync function after a run, and the scheduled checks — need the same reading the screens take
 * (`evaluateBankSync`); this puts the rows in order for it, as `src/lib/health/data.ts` does for the
 * screens, so no sender restates a rule of §4.1–§4.5.
 *
 * Dependency-free with no I/O (AGENTS.md, "Domain logic goes in supabase/functions/_shared/").
 */

import { newestConnectionPerInstitution, type ConnectionRecord } from "./freshness.ts";
import { evaluateBankSync, type BankSyncReading } from "./syncBanner.ts";
import {
  readRunForConnection,
  type StoredConnectionOutcome,
  type SyncAccount,
  type SyncConnection,
  type SyncRunRecord,
} from "./syncRunParts.ts";
import { toMillis, type Timestamp } from "./time.ts";

/** The newest `sync_runs` a reader fetches (≈ 20 days at three a day; the screens read the same, /cto 2026-11-06). */
export const SYNC_RUNS_READ = 60;

/** `connection_accesses` of the last 48 h: `{next}` looks at most a day behind the slots it tries. */
export const SYNC_ACCESS_HOURS_READ = 48;

/** A `sync_runs` row as PostgREST returns it. */
export interface SyncRunRow {
  id: string;
  started_at: string;
  status: string;
  connection_outcomes: StoredConnectionOutcome[] | null;
}

/** A run with its id, so that a sender can say which run a banner is about. */
export type IdentifiedSyncRun = SyncRunRecord & { id: string };

export function syncRunFromRow(row: SyncRunRow): IdentifiedSyncRun {
  return {
    id: row.id,
    status: row.status,
    startedAt: row.started_at,
    connectionOutcomes: row.connection_outcomes ?? [],
  };
}

/** An account that belongs to a bank connection (an uploaded account has none and no place in the sync). */
export type ConnectionAccount = SyncAccount & { connectionId: string };

/** One `connection_accesses` row. */
export interface ConnectionAccess {
  connectionId: string;
  accessedAt: Timestamp;
}

/** The rows the reading is computed from, besides the connections. */
export interface SyncReadingRows {
  /** The newest `SYNC_RUNS_READ` runs, any order. */
  runs: readonly SyncRunRecord[];
  /** Every account with a connection. */
  accounts: readonly ConnectionAccount[];
  /** The accesses of the last `SYNC_ACCESS_HOURS_READ` hours. */
  accesses: readonly ConnectionAccess[];
}

/** One counted bank: its connection, its accounts and its sync reading. */
export interface BankSyncContext {
  connection: SyncConnection;
  accounts: SyncAccount[];
  reading: BankSyncReading;
}

function syncConnectionOf(connection: ConnectionRecord): SyncConnection {
  return {
    id: connection.id,
    institutionName: connection.institutionName,
    createdAt: connection.createdAt,
    status: connection.status,
    consentValidUntil: connection.consentValidUntil,
    lastSuccessfulSyncAt: connection.lastSuccessfulSyncAt,
  };
}

/**
 * `evaluateBankSync` for the connection that counts for each institution, in the connections'
 * order. `scheduleDead` is `scheduleHealth(...).dead`, which the caller already has.
 */
export function bankSyncContexts(
  input: SyncReadingRows & {
    now: Date;
    connections: readonly ConnectionRecord[];
    scheduleDead: boolean;
  },
): BankSyncContext[] {
  return newestConnectionPerInstitution(input.connections).map((record) => {
    const connection = syncConnectionOf(record);
    const accounts = input.accounts
      .filter((account) => account.connectionId === record.id)
      .map((account) => ({ id: account.id, ebAccountUid: account.ebAccountUid, kind: account.kind }));
    const reading = evaluateBankSync({
      connection,
      accounts,
      runs: input.runs,
      accessedAt: input.accesses
        .filter((access) => access.connectionId === record.id)
        .map((access) => access.accessedAt),
      scheduleDead: input.scheduleDead,
      now: input.now,
    });
    return { connection, accounts, reading };
  });
}

/**
 * The newest run (by start) that worked on the bank (§4.1), or `undefined`: the run the bank's
 * failure banner is about. Of runs that started at the same instant the first given wins, as
 * `evaluateBankSync` reads them.
 */
export function newestWorkedRun<T extends SyncRunRecord>(
  runs: readonly T[],
  connection: SyncConnection,
  accounts: readonly SyncAccount[],
): T | undefined {
  let newest: T | undefined;
  let newestMs = Number.NEGATIVE_INFINITY;
  for (const run of runs) {
    if (readRunForConnection(run, connection, accounts).type !== "worked") continue;
    const startedMs = toMillis(run.startedAt, "started_at");
    if (startedMs > newestMs) {
      newest = run;
      newestMs = startedMs;
    }
  }
  return newest;
}
