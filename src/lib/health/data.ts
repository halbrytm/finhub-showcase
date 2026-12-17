// Server-only: reads the rows job 3's two screens (Więcej, Połączenia) turn into health, under the
// member's own session. One module, so the two screens cannot disagree about what the rows say.
// Every rule and word is in `_shared/health/`; nothing here restates a threshold.

import { evaluateHealth, type ConnectionRecord, type Health } from "@shared/health/freshness.ts";
import type { BannerDismissal } from "@shared/health/labels.ts";
import { evaluateBankSync, type BankSyncReading, type OrderedBanner } from "@shared/health/syncBanner.ts";
import { composeBanners } from "@shared/health/syncScreens.ts";
import type { StoredConnectionOutcome } from "@shared/health/syncRunParts.ts";
import { createClient } from "@/lib/supabase/server";
import { accountLabel, ISKRA_INSTITUTION } from "@/lib/transakcje/accounts";
import { visibleTransactions } from "@/lib/transakcje/visibility";

export interface ConnectionRow {
  id: string;
  institution_name: string;
  created_at: string;
  status: ConnectionRecord["status"];
  consent_valid_until: string;
  last_successful_sync_at: string | null;
  last_error: string | null;
}

type Supabase = Awaited<ReturnType<typeof createClient>>;

/** The newest finished and running runs one render reads (≈ 20 days at three a day, /cto 2026-11-06); a part that did not arrive in them reads as never arrived. */
const RUNS_READ = 60;

/** `connection_accesses` of the last 48 h: `{next}` looks at most a day behind the slots it tries. */
const ACCESS_HOURS_READ = 48;

/** An account that belongs to a bank connection (an uploaded account has none and no place in the sync). */
export interface ConnectionAccountRow {
  id: string;
  connection_id: string;
  eb_account_uid: string;
  kind: string;
}

export interface HealthData {
  /** The server's clock, read once: ages never use the phone's. */
  now: Date;
  health: Health;
  /** One reading per counted connection, in `health.banks` order: its sync banner (§4.2) and balance notes (§4.7). */
  sync: BankSyncReading[];
  /** `backups.ran_at` of the newest backup, or null when none exists. */
  backupAt: string | null;
}

/** The health reading with the rows it was computed from. */
export type HealthReading = HealthData & {
  connections: ConnectionRow[];
  /** The accounts with a connection, by name (every connection's, not only the counted one's). */
  accounts: ConnectionAccountRow[];
  /** The newest run by start (any status), or null when none exists. */
  newestRun: { started_at: string; finished_at: string | null } | null;
};

interface RunRow {
  started_at: string;
  finished_at: string | null;
  status: string;
  connection_outcomes: StoredConnectionOutcome[] | null;
}

async function readHealth(supabase: Supabase): Promise<HealthReading> {
  const now = new Date();
  const accessesSince = new Date(now.getTime() - ACCESS_HOURS_READ * 60 * 60 * 1000).toISOString();
  // One read per table, together. The runs are cut to the newest 60 and the accesses to 48 h — both far
  // under PostgREST's 1000 rows; every one is ordered explicitly.
  const [connections, runs, accounts, accesses, backup] = await Promise.all([
    supabase
      .from("bank_connections")
      .select("id, institution_name, created_at, status, consent_valid_until, last_successful_sync_at, last_error"),
    supabase
      .from("sync_runs")
      .select("started_at, finished_at, status, connection_outcomes")
      .order("started_at", { ascending: false })
      .limit(RUNS_READ),
    supabase
      .from("accounts")
      .select("id, connection_id, eb_account_uid, kind")
      .not("connection_id", "is", null)
      .order("name")
      .order("id"),
    supabase
      .from("connection_accesses")
      .select("connection_id, accessed_at")
      .gte("accessed_at", accessesSince)
      .order("accessed_at", { ascending: false }),
    supabase.from("backups").select("ran_at").order("ran_at", { ascending: false }).limit(1),
  ]);
  if (connections.error) throw new Error(`bank_connections: ${connections.error.message}`);
  if (runs.error) throw new Error(`sync_runs: ${runs.error.message}`);
  if (accounts.error) throw new Error(`accounts: ${accounts.error.message}`);
  if (accesses.error) throw new Error(`connection_accesses: ${accesses.error.message}`);
  if (backup.error) throw new Error(`backups: ${backup.error.message}`);

  const rows = connections.data as ConnectionRow[];
  const runRows = runs.data as RunRow[];
  // An uploaded account has no `eb_account_uid`; it also has no connection, which the read filtered out.
  const accountRows = (accounts.data as (Omit<ConnectionAccountRow, "eb_account_uid"> & { eb_account_uid: string | null })[]).filter(
    (account): account is ConnectionAccountRow => account.eb_account_uid !== null,
  );
  const health = evaluateHealth({
    connections: rows.map((c) => ({
      id: c.id,
      institutionName: c.institution_name,
      createdAt: c.created_at,
      status: c.status,
      consentValidUntil: c.consent_valid_until,
      lastSuccessfulSyncAt: c.last_successful_sync_at,
      lastError: c.last_error,
    })),
    runs: runRows.map((r) => ({ startedAt: r.started_at })),
    now,
  });

  const byId = new Map(rows.map((c) => [c.id, c]));
  const sync = health.banks.map((bank) => {
    const connection = byId.get(bank.connectionId)!;
    return evaluateBankSync({
      connection: {
        id: connection.id,
        institutionName: connection.institution_name,
        createdAt: connection.created_at,
        status: connection.status,
        consentValidUntil: connection.consent_valid_until,
        lastSuccessfulSyncAt: connection.last_successful_sync_at,
      },
      accounts: accountRows
        .filter((account) => account.connection_id === bank.connectionId)
        .map((account) => ({ id: account.id, ebAccountUid: account.eb_account_uid, kind: account.kind })),
      runs: runRows.map((r) => ({
        status: r.status,
        startedAt: r.started_at,
        connectionOutcomes: r.connection_outcomes ?? [],
      })),
      accessedAt: (accesses.data as { connection_id: string; accessed_at: string }[])
        .filter((access) => access.connection_id === bank.connectionId)
        .map((access) => access.accessed_at),
      scheduleDead: health.schedule.dead,
      now,
    });
  });

  const backupAt = (backup.data as { ran_at: string }[])[0]?.ran_at ?? null;
  const newest = runRows[0];
  return {
    now,
    health,
    sync,
    backupAt,
    connections: rows,
    accounts: accountRows,
    newestRun: newest === undefined ? null : { started_at: newest.started_at, finished_at: newest.finished_at },
  };
}

/** The reading Home's banners are computed from, started by the page so that Home's balance cards
 * take their connections from the same read (#114: `bank_connections` is read once per render). */
export async function readHomeHealth(): Promise<HealthReading> {
  return readHealth(await createClient());
}

/** What Więcej reads (§4.3). */
export async function loadHealthData(): Promise<HealthData> {
  const { now, health, sync, backupAt } = await readHealth(await createClient());
  return { now, health, sync, backupAt };
}

export interface LastRun {
  startedAt: string;
  /** Null while the run is still going. */
  finishedAt: string | null;
  /** Bank rows (`origin = 'bank'`) a member may see, inserted inside the run's start-finish window. */
  newBankRows: number;
}

export interface ConnectionsData extends HealthData {
  /** The newest run by start, or null when none exists. */
  lastRun: LastRun | null;
  /** Account names per connection id, as every other screen names accounts. */
  accountNames: Map<string, string[]>;
  /** `bank_connections.consent_valid_until` per connection id. */
  consentValidUntil: Map<string, string>;
  /**
   * Iskra only (Iskra spec AC8): per connection id, `transaction_date_resolved` of the oldest stored row of
   * the connection's accounts, `YYYY-MM-DD`. Absent for a connection with no rows yet.
   */
  historySince: Map<string, string>;
}

/** What Połączenia reads (§4.4): Więcej's reading, plus the last run's window and the accounts. */
export async function loadConnectionsData(): Promise<ConnectionsData> {
  const supabase = await createClient();
  const { now, health, sync, backupAt, connections, accounts, newestRun } = await readHealth(supabase);

  const institutionOf = new Map(connections.map((c) => [c.id, c.institution_name]));
  const accountNames = new Map<string, string[]>();
  const accountIds = new Map<string, string[]>();
  // `accounts` holds only accounts with a connection: an uploaded one has no place on Połączenia's bank lines (AC18).
  for (const account of accounts) {
    const names = accountNames.get(account.connection_id) ?? [];
    names.push(accountLabel(institutionOf.get(account.connection_id) ?? null, account.kind));
    accountNames.set(account.connection_id, names);
    accountIds.set(account.connection_id, [...(accountIds.get(account.connection_id) ?? []), account.id]);
  }

  // „historia od” (Iskra spec AC8): one query per Iskra card, the oldest stored row's resolved date —
  // ordered and cut to one row by the database, never a read of the rows. Stored, so not narrowed
  // by `visibleTransactions`: the line says how far back the sync reached, not what a list shows.
  const historySince = new Map<string, string>();
  await Promise.all(
    health.banks
      .filter((bank) => bank.institutionName === ISKRA_INSTITUTION)
      .map(async (bank) => {
        const ids = accountIds.get(bank.connectionId) ?? [];
        if (ids.length === 0) return;
        const oldest = await supabase
          .from("transactions")
          .select("transaction_date_resolved")
          .in("account_id", ids)
          .order("transaction_date_resolved", { ascending: true })
          .limit(1);
        if (oldest.error) throw new Error(`transactions: ${oldest.error.message}`);
        const row = (oldest.data as { transaction_date_resolved: string }[])[0];
        if (row !== undefined) historySince.set(bank.connectionId, row.transaction_date_resolved);
      }),
  );

  const run = newestRun ?? undefined;
  let lastRun: LastRun | null = null;
  if (run !== undefined) {
    let query = visibleTransactions(
      supabase.from("transactions").select("id", { count: "exact", head: true }),
    )
      .eq("origin", "bank")
      .gte("inserted_at", run.started_at);
    // A run still going has no end yet: its window is open.
    if (run.finished_at !== null) query = query.lte("inserted_at", run.finished_at);
    const counted = await query;
    if (counted.error) throw new Error(`transactions: ${counted.error.message}`);
    lastRun = { startedAt: run.started_at, finishedAt: run.finished_at, newBankRows: counted.count ?? 0 };
  }

  const consentValidUntil = new Map(connections.map((c) => [c.id, c.consent_valid_until]));
  return { now, health, sync, backupAt, lastRun, accountNames, consentValidUntil, historySince };
}

/**
 * What Home's banner slot shows (§4.6): the dead-schedule banner, the sync banners per bank
 * (`evaluateBankSync`), job 3's stale-bank banner for a bank in the fallback, and the signed-in
 * member's undismissed consent banners (`banner_dismissals`, RLS returns only theirs, AC7) — ordered
 * and capped at two by `composeBanners`. `reading`, when given, is `readHomeHealth()` as the page
 * already started it.
 */
export async function loadHomeBanners(reading?: Promise<HealthReading>): Promise<OrderedBanner[]> {
  const supabase = await createClient();
  const [{ health, sync, now }, dismissals] = await Promise.all([
    reading ?? readHealth(supabase),
    supabase.from("banner_dismissals").select("banner_key, level"),
  ]);
  if (dismissals.error) throw new Error(`banner_dismissals: ${dismissals.error.message}`);
  return composeBanners(
    {
      health,
      sync,
      now,
      dismissals: (dismissals.data as { banner_key: string; level: BannerDismissal["level"] }[]).map((d) => ({
        bannerKey: d.banner_key,
        level: d.level,
      })),
    },
    "home",
  );
}
