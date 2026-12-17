import { createClient } from "@/lib/supabase/server";
import type { Closure } from "@/lib/month-lock/closed";
import type { Supabase } from "@/lib/transakcje/merchant-state";
import { shiftMonth } from "@shared/calendar.ts";
import type { ConnectionStatus } from "@shared/health/consentLevel.ts";
import type { ChecklistConnection } from "@shared/month/checklist.ts";
import { loadMonth, sharedReads, type MonthData } from "@/lib/transakcje/data";
import { readGapIds } from "@/lib/pairs/gaps";
import { uploadedAccountsFrom, type UploadedAccountView } from "@/lib/sosna/accounts";

// Everything the Miesiąc screen reads, through the signed-in user's own session (row-level
// policies decide what comes back; there is no service role in `src/`). The month and the one
// before it are read with Transakcje's own loader, so that a transaction, its category and its
// exclusion from settlements mean the same on both screens; the figures are computed from them by
// the pure rules in `_shared/month/`, not here.

export interface MiesiacData {
  /** The selected month's rows, with the categories and accounts to draw them. */
  month: MonthData;
  /** The previous month's rows, whole: the figures are compared with them (§6.5). The first
   * month the app holds has a previous one too, which is empty until older history is imported. */
  previous: MonthData;
  /** Every bank connection, expired ones included: AC31 reads the newest of each institution. */
  connections: ChecklistConnection[];
  /** Whether a `closed_months` row exists for the month (§6.2). */
  closed: boolean;
  /** Who closed the month and when; `null` when it is open. Absent reads as `null`. */
  closure?: Closure | null;
  /** "Zmieniono po zamknięciu" (soft close, AC7): the transactions listed in the month that were
   * inserted or changed after it was closed. 0 for a month that is not closed. */
  changedCount?: number;
  /** The active manual items in creation order, each with its newest "Stan na" (manual-balances
   * spec §4.4); the checklist's "Stany ręczne nieaktualne" is computed from them. */
  manualItems: ManualItemLatest[];
  /** The uploaded (Sosna) accounts with their "dane do" (sosna spec AC37), ordered by name. */
  uploadedAccounts: UploadedAccountView[];
  /** How many of the month's listed rows are own-transfer gaps (sosna spec AC36). */
  gapCount: number;
}

export interface ManualItemLatest {
  name: string;
  /** The item's newest `as_of` overall, `null` when it has no entry. */
  latestAsOf: string | null;
}

interface ConnectionRecord {
  id: string;
  institution_name: string;
  created_at: string;
  status: ConnectionStatus;
  last_successful_sync_at: string | null;
}

/** Every bank connection, expired ones included: AC31 reads the newest of each institution. */
export async function readConnections(supabase: Supabase): Promise<ChecklistConnection[]> {
  // The columns AC31 reads; `eb_session_id` is a credential-adjacent value and is not asked for.
  const { data, error } = await supabase
    .from("bank_connections")
    .select("id, institution_name, created_at, status, last_successful_sync_at");
  if (error) throw new Error(`bank_connections: ${error.message}`);
  return (data as ConnectionRecord[]).map((row) => ({
    id: row.id,
    institutionName: row.institution_name,
    createdAt: row.created_at,
    status: row.status,
    lastSuccessfulSyncAt: row.last_successful_sync_at,
  }));
}

/** Active manual items in creation order with their newest entry's date: one row read per item. */
export async function readManualItems(supabase: Supabase): Promise<ManualItemLatest[]> {
  const items = await supabase
    .from("manual_items")
    .select("id, name")
    .is("archived_at", null)
    .order("position", { ascending: true });
  if (items.error) throw new Error(`manual_items: ${items.error.message}`);
  const rows = items.data as { id: string; name: string }[];
  return Promise.all(
    rows.map(async (item) => {
      const latest = await supabase
        .from("manual_balances")
        .select("as_of")
        .eq("item_id", item.id)
        .order("as_of", { ascending: false })
        .limit(1);
      if (latest.error) throw new Error(`manual_balances: ${latest.error.message}`);
      const found = latest.data as { as_of: string }[];
      return { name: item.name, latestAsOf: found[0]?.as_of ?? null };
    }),
  );
}

/** How many of `rows` are own-transfer gaps (sosna spec AC36); the same rule as `bez-pary=1`. */
export async function readGapCount(supabase: Supabase, rows: readonly { id: string }[]): Promise<number> {
  const gaps = await readGapIds(supabase);
  return rows.filter((row) => gaps.has(row.id)).length;
}

/**
 * Everything Miesiąc draws. The two months share one set of reads (`sharedReads`: the categories,
 * the accounts, the seen state, the names and the pairs are read once, #114), and every read starts
 * as soon as what it depends on is in: the change-after-close ids wait only for the closure, the gap
 * ids only for the pairing setting and the accounts. The gap count and the change count are taken
 * over the selected month's listed rows, as before.
 */
export async function loadMiesiac(month: string): Promise<MiesiacData> {
  const supabase = await createClient();
  const reads = sharedReads(supabase);

  const closureRead = reads.closure(month);
  const [current, previous, connections, closure, manualItems, uploadedAccounts, gaps, changed] = await Promise.all([
    loadMonth(month, {}, reads),
    loadMonth(shiftMonth(month, -1), {}, reads),
    readConnections(supabase),
    closureRead,
    readManualItems(supabase),
    uploadedAccountsFrom(supabase, reads.accounts()),
    reads.gapIds(),
    reads.closureRow(month).then((found) => (found === null ? null : reads.changedAfterClose(month, found.closed_at))),
  ]);
  const gapCount = current.rows.filter((row) => gaps.has(row.id)).length;

  // Counted over the rows the month lists, so a deleted cash entry or a paired or expired hold is
  // not in it (the same rows Transakcje shows under `zmienione=1`).
  const changedCount = changed === null ? 0 : current.rows.filter((row) => changed.has(row.id)).length;

  return { month: current, previous, connections, closed: closure !== null, closure, changedCount, manualItems, uploadedAccounts, gapCount };
}
