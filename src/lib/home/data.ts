import { warsawDate } from "@shared/calendar.ts";
import { createClient } from "@/lib/supabase/server";
import { commentsOf, readMemberNames } from "@/lib/comments/read";
import { early, once } from "@/lib/early";
import { readPartnerAccounts } from "@/lib/pairs/links";
import { openApp } from "@/lib/seen/state";
import { loadManualItems, type ManualItemRecord } from "@/lib/manual/data";
import { uploadedAccountsFrom, type UploadedAccountView } from "@/lib/sosna/accounts";
import {
  categoryFlagsMap,
  choicesOf,
  newIdsOf,
  partnerAccountsOf,
  readAccountRows,
  readTransactions,
  ROW_COLUMNS,
  toListRow,
  type MonthData,
  type TransactionRecord,
} from "@/lib/transakcje/data";
import { budgetMarksOf } from "@/lib/transakcje/budget-marks";

// Everything Home reads, through the signed-in member's own session (RLS decides what comes back;
// there is no service role in `src/`). `open_app()` is called first, once per render, and "new" is
// computed from the row it returns: the baseline it hands back is the one this render measures
// against. Home renders on every foreground (see `refresh-on-foreground.tsx`), so every foreground
// is one `open_app()` call (spec §6.2).
//
// After `open_app()` the reads go out in two rounds (#114): everything that depends on nothing —
// the transactions, the categories, the one `accounts` read (choices, balance cards and the uploaded
// accounts are all taken from it), the manual items and the member names — and then what depends on
// those: the cleared ids, the pairs, the manual entries and the uploaded balances. No transaction is
// read before `open_app()` returns: a row a sync commits in between must still be new next time
// (migration 20261004200000).

export type { ManualEntryRecord, ManualItemRecord } from "@/lib/manual/data";

export interface ConnectionRecord {
  id: string;
  institution_name: string;
  status: "active" | "expired" | "rejected";
  last_successful_sync_at: string | null;
  /** `bank_connections.created_at`: tells a renewal (a newer `active` connection of the same bank) from the
   * expired one it replaced (#190). Absent only in a hand-built record. */
  created_at?: string;
}

export interface BalanceRecord {
  balance_type: "ITBD" | "ITAV";
  amount_minor: number;
  currency: string;
  /** The bank's own date for the balance; `null` on Lazur (decision 2026-09-20). */
  reference_date?: string | null;
  /** When the sync last stored this balance (`timestamptz`). */
  fetched_at?: string;
}

export interface AccountRecordWithBalances {
  id: string;
  kind: string;
  currency: string;
  /** `null` on an uploaded account (Sosna), which has no connection. */
  connection_id: string | null;
  balances: BalanceRecord[];
}

export interface HomeData {
  now: Date;
  /** Warsaw `YYYY-MM-DD`. */
  today: string;
  yesterday: string;
  /** Drawn rows' source: the window's rows and the earlier rows that are new. */
  data: MonthData;
  /**
   * Dated in the recent window — today and the six days before it, Warsaw time (`WINDOW_DAYS`) —
   * newest first (the order they were read in). Every row of each of those days, new or not.
   */
  recent: MonthData["rows"];
  /** Dated before the window's first day and new to this member, newest first. */
  earlierNew: MonthData["rows"];
  connections: ConnectionRecord[];
  accounts: AccountRecordWithBalances[];
  /** Active manual items in creation order (`position`), each with its latest entries. */
  manualItems: ManualItemRecord[];
  /** Uploaded (Sosna) accounts with their current balance (sosna spec §4.4). */
  uploadedAccounts?: UploadedAccountView[];
  /** The baseline this render measured "new" against, for the client cache (#116). */
  seenBaseline?: string | null;
}

/** Home lists today and the six days before it in full (smooth-small-fixes spec §4.5). */
const WINDOW_DAYS = 7;

function daysBefore(day: string, count: number): string {
  return new Date(Date.parse(`${day}T00:00:00.000Z`) - count * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

/** What the page has already started reading for another part of Home (#114). */
export interface HomeShared {
  /** The connection rows of the banners' health reading: `bank_connections` is read once. */
  connections?: Promise<readonly ConnectionRecord[]>;
  /** Called once `open_app()` has returned, with this render's client: where the page starts a read of
   * its own that touches transactions (the category drawers' list, #119), which must not go out
   * before it, beside this loader's first round. */
  afterOpen?: (supabase: Awaited<ReturnType<typeof createClient>>) => void;
}

async function readConnections(supabase: Awaited<ReturnType<typeof createClient>>): Promise<ConnectionRecord[]> {
  const result = await supabase.from("bank_connections").select("id, institution_name, status, last_successful_sync_at, created_at");
  if (result.error) throw new Error(`bank_connections: ${result.error.message}`);
  return result.data as ConnectionRecord[];
}

export async function loadHome(shared: HomeShared = {}): Promise<HomeData> {
  const supabase = await createClient();

  // First, before any read: the seen state this render is measured against.
  const member = await openApp(supabase);
  shared.afterOpen?.(supabase);

  const now = new Date();
  const today = warsawDate(now);
  const yesterday = daysBefore(today, 1);
  // The window's first day, by calendar date: a window crossing a month boundary is no special case.
  const windowStart = daysBefore(today, WINDOW_DAYS - 1);

  const accountRows = early(readAccountRows(supabase));
  const names = once(() => readMemberNames(supabase));
  const partners = once(() => readPartnerAccounts(supabase));
  const recentRead = early(
    readTransactions(
      supabase,
      (query) => query.gte("transaction_date_resolved", windowStart).lte("transaction_date_resolved", today),
      ROW_COLUMNS,
    ),
  );
  // Candidates of the rule for days before the window: inserted after the baseline. The rule is
  // applied below. A row in the window is never one of them, so no row is drawn twice.
  const earlierRead = early(
    member.state === null
      ? Promise.resolve<TransactionRecord[]>([])
      : readTransactions(
          supabase,
          (query) =>
            query
              .lt("transaction_date_resolved", windowStart)
              .gt("inserted_at", member.state!.baseline),
          ROW_COLUMNS,
        ),
  );
  // The cleared ids as soon as the rows are in, beside the reads that wait for nothing. The pairs are
  // asked for as soon as a candidate row is paired: the map is the same whichever rows end up drawn,
  // and `partnerAccountsOf` below decides, from the drawn rows, whether it is used.
  const rowsRead = Promise.all([recentRead, earlierRead]);
  const newIdsRead = rowsRead.then(([recent, earlier]) => {
    const candidates = [...recent, ...earlier];
    if (candidates.some((record) => record.transaction_pair_members != null)) partners();
    return newIdsOf(supabase, member, candidates);
  });
  const [{ categories, accounts: choices }, connections, accounts, manualItems, uploadedAccounts, newIdList, [recentRecords, earlierRecords]] =
    await Promise.all([
      choicesOf(supabase, accountRows),
      shared.connections ?? readConnections(supabase),
      accountRows,
      loadManualItems(supabase, names()),
      uploadedAccountsFrom(supabase, accountRows),
      newIdsRead,
      rowsRead,
    ]);
  const categoryFlags = categoryFlagsMap(categories);

  const newIds = new Set(newIdList);
  const earlierNewRecords = earlierRecords.filter((record) => newIds.has(record.id));
  const shown = [...recentRecords, ...earlierNewRecords];

  const [comments, partnerAccounts] = await Promise.all([
    commentsOf(supabase, shown, names),
    partnerAccountsOf(supabase, shown, partners),
  ]);
  const data: MonthData = {
    rows: shown.map((record) => toListRow(record, categoryFlags)),
    pendingIds: shown.filter((r) => r.hold_state === "pending").map((r) => r.id),
    newIds: [...newIds],
    comments,
    partnerAccounts,
    budgetMarks: budgetMarksOf(shown),
    categories,
    accounts: choices,
  };

  return {
    now,
    today,
    yesterday,
    data,
    recent: data.rows.slice(0, recentRecords.length),
    earlierNew: data.rows.slice(recentRecords.length),
    connections: connections.map(({ id, institution_name, status, last_successful_sync_at, created_at }) => ({
      id,
      institution_name,
      status,
      last_successful_sync_at,
      created_at,
    })),
    accounts: accounts.map(({ id, kind, currency, connection_id, balances }) => ({
      id,
      kind,
      currency,
      connection_id,
      balances,
    })),
    manualItems,
    uploadedAccounts,
    seenBaseline: member.state?.baseline ?? null,
  };
}
