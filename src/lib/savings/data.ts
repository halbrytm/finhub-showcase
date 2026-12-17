import { warsawDate } from "@shared/calendar.ts";
import type { Direction } from "@shared/money.ts";
import { SAVINGS_ITEM_GROUP } from "@shared/savings/positions.ts";
import {
  buildSavings,
  interestCategoryIds,
  savingsMonths,
  savingsRowsFrom,
  type SavingsView,
} from "@shared/savings/series.ts";
import { savingsHistoryMonths } from "@shared/savings/window.ts";
import type {
  ManualEntryInput,
  ManualItemInput,
  SavingsInput,
  StatementAccountInput,
  StatementRowInput,
  UploadInput,
} from "@shared/savings/types.ts";
import { readAll } from "@/lib/supabase/read-all";
import { createClient } from "@/lib/supabase/server";
import { early } from "@/lib/early";
import { readCategories, type Supabase } from "@/lib/transakcje/data";
import { visibleTransactions } from "@/lib/transakcje/visibility";

// What the savings screens read (.ai/specs/2026-10-24-savings-detail.md §6, §7; task S1, #152),
// through the signed-in member's own session: RLS decides what comes back, and there is no service
// role in `src/`. Nothing here computes a figure; `_shared/savings/` does, on what this returns.
//
// REQUESTS. With M manual savings items (archived included), A uploaded accounts and P pages:
//   round 1, together:
//     1. `manual_items` of group `oszczednosci`, archived included (`loadManualItems` filters
//        `archived_at is null`, src/lib/manual/data.ts:47; this read does not)       — 1 per 1000
//     2. `accounts` that are uploaded ones (`kind = savings`, no connection)          — 1 per 1000
//     3. `categories`, as Transakcje reads them (`readCategories`)                    — 1 per 1000
//   round 2, each as soon as the ids it needs are in:
//     4. `manual_balances` of those items, every entry (skipped when M = 0)           — 1 per 1000
//     5. `account_uploads` of those accounts, never the `file` column (skipped when A = 0)
//                                                                                     — 1 per 1000
//     6. `transactions` of those accounts booked from `savingsRowsFrom` through today, with their
//        pair and split parts embedded as Transakcje reads them (skipped when A = 0)  — 1 per 1000
//     7. each account's rows booked BEFORE `savingsRowsFrom`, its whole earlier history, the same
//        columns (one paged read per account)                                       — A, 1 per 1000
// So 6 + A requests while every read fits in one page; today (two Sosna accounts, a handful of
// items) that is 8. Each paged read is ordered by a total order (known trap 5) and read in pages of
// 1000 until a page comes back short (known trap 4: PostgREST's `max_rows`). No read is per month.
//
// WHOLE HISTORY (/cto, 2026-10-25; task S4, #163, spec §7). Reads 4, 6 and 7 together are every
// manual entry and every row of the statement accounts up to today. Reads 6 and 7 are still cut at the
// default window's `savingsRowsFrom` — the request shape S1 was verified with — and that cut is only
// where the read is split, not what is computed: once everything is in, the months are the whole
// history (`savingsHistoryMonths`: from the oldest month with any position's data, at least the last
// 12), `rowsFrom` is 1 January of that history's first year, and the rows are re-divided at it into
// `rows` (what the figures read) and `earlierRows` (only an account's rows from before the history's
// first year can fall there — an account with no upload, which is no position — and only the
// consistency check reads them, AC4b). Read 7 also gives the oldest booking day (§4.1 „No data”).
//
// COST ON A LONG HISTORY. The requests stay 6 + A whatever the history's length; what grows is the
// rows they return and the months computed. Rows: Sosna is the only uploaded bank, with two accounts
// and a few dozen rows a year each (the first year-to-date file was about 43 rows, Sosna spec §4.4),
// so ten years stay inside one page per account; manual entries are a handful a month. Computation:
// `buildSavings` takes each month's balance by scanning the position's rows or entries, so the work is
// months × (rows + entries) per position — ten years of the expected data is 120 × a few hundred
// comparisons per position. The screens receive every month's figures (a few hundred bytes per month
// and position in the page's payload) and draw the bars of every month, panned by one transform.

interface ManualItemRow {
  id: string;
  name: string;
  item_group: string;
  position: number;
  created_at: string;
  archived_at: string | null;
}

interface ManualBalanceRow {
  item_id: string;
  as_of: string;
  amount_minor: number;
}

interface AccountRow {
  id: string;
  display_name: string | null;
}

interface UploadRow {
  id: string;
  account_id: string;
  uploaded_at: string;
  balance_minor: number;
  balance_as_of: string;
}

interface TransactionRow {
  id: string;
  account_id: string;
  booking_date: string;
  amount_minor: number;
  currency: string;
  direction: Direction;
  category_id: string | null;
  /** One-to-one through the primary key, as `ListRecord.transaction_pair_members`. */
  transaction_pair_members: { pair_id: string } | null;
  /** One-to-many, in no order (known trap 5; `split.ts` sorts). */
  transaction_split_parts: { category_id: string; amount_minor: number }[] | null;
}

const TRANSACTION_COLUMNS =
  "id, account_id, booking_date, amount_minor, currency, direction, category_id, transaction_pair_members(pair_id), transaction_split_parts(category_id, amount_minor)";

function readManualItems(supabase: Supabase): Promise<ManualItemRow[]> {
  return readAll<ManualItemRow>("manual_items", (from, to) =>
    supabase
      .from("manual_items")
      .select("id, name, item_group, position, created_at, archived_at")
      .eq("item_group", SAVINGS_ITEM_GROUP)
      .order("position", { ascending: true })
      .range(from, to)
      .returns<ManualItemRow[]>(),
  );
}

function readUploadedAccounts(supabase: Supabase): Promise<AccountRow[]> {
  return readAll<AccountRow>("accounts", (from, to) =>
    supabase
      .from("accounts")
      .select("id, display_name")
      .eq("kind", "savings")
      .is("connection_id", null)
      .order("id", { ascending: true })
      .range(from, to)
      .returns<AccountRow[]>(),
  );
}

async function readManualBalances(supabase: Supabase, itemIds: readonly string[]): Promise<ManualBalanceRow[]> {
  if (itemIds.length === 0) return [];
  return readAll<ManualBalanceRow>("manual_balances", (from, to) =>
    supabase
      .from("manual_balances")
      .select("item_id, as_of, amount_minor")
      .in("item_id", [...itemIds])
      .order("item_id", { ascending: true })
      .order("as_of", { ascending: true })
      .range(from, to)
      .returns<ManualBalanceRow[]>(),
  );
}

async function readUploads(supabase: Supabase, accountIds: readonly string[]): Promise<UploadRow[]> {
  if (accountIds.length === 0) return [];
  return readAll<UploadRow>("account_uploads", (from, to) =>
    supabase
      .from("account_uploads")
      .select("id, account_id, uploaded_at, balance_minor, balance_as_of")
      .in("account_id", [...accountIds])
      .order("id", { ascending: true })
      .range(from, to)
      .returns<UploadRow[]>(),
  );
}

async function readRows(
  supabase: Supabase,
  accountIds: readonly string[],
  rowsFrom: string,
  today: string,
): Promise<TransactionRow[]> {
  if (accountIds.length === 0) return [];
  return readAll<TransactionRow>("transactions", (from, to) =>
    visibleTransactions(supabase.from("transactions").select(TRANSACTION_COLUMNS))
      .in("account_id", [...accountIds])
      .gte("booking_date", rowsFrom)
      .lte("booking_date", today)
      .order("booking_date", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to)
      .returns<TransactionRow[]>(),
  );
}

/** One account's rows booked before `rowsFrom`, oldest first: its whole earlier history (read 7). */
function readEarlierRows(supabase: Supabase, accountId: string, rowsFrom: string): Promise<TransactionRow[]> {
  return readAll<TransactionRow>("transactions", (from, to) =>
    visibleTransactions(supabase.from("transactions").select(TRANSACTION_COLUMNS))
      .eq("account_id", accountId)
      .lt("booking_date", rowsFrom)
      .order("booking_date", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to)
      .returns<TransactionRow[]>(),
  );
}

function toRow(row: TransactionRow): StatementRowInput {
  return {
    id: row.id,
    bookingDate: row.booking_date,
    direction: row.direction,
    amountMinor: Number(row.amount_minor),
    currency: row.currency,
    categoryId: row.category_id,
    paired: row.transaction_pair_members != null,
    extraParts: (row.transaction_split_parts ?? []).map((part) => ({
      categoryId: part.category_id,
      amountMinor: Number(part.amount_minor),
    })),
  };
}

function groupBy<T>(rows: readonly T[], key: (row: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) groups.set(key(row), [...(groups.get(key(row)) ?? []), row]);
  return groups;
}

/**
 * The input of `buildSavings` for `today` (Warsaw) and the whole history (spec §7): every manual savings
 * item (archived included) with all its entries, and every uploaded account with its uploads, its rows
 * from the history's `savingsRowsFrom` through today, its earlier rows and its oldest booking day; the
 * months from the oldest month with any position's data (at least the last 12). See REQUESTS.
 */
export async function readSavingsInput(supabase: Supabase, today: string): Promise<SavingsInput> {
  // Where reads 6 and 7 are cut: the default window's first year (see WHOLE HISTORY).
  const readFrom = savingsRowsFrom(savingsMonths(today));

  const itemsRead = early(readManualItems(supabase));
  const accountsRead = early(readUploadedAccounts(supabase));
  const categoriesRead = early(readCategories(supabase));
  const balancesRead = early(itemsRead.then((items) => readManualBalances(supabase, items.map((item) => item.id))));
  const accountIds = accountsRead.then((accounts) => accounts.map((account) => account.id));
  const uploadsRead = early(accountIds.then((ids) => readUploads(supabase, ids)));
  const rowsRead = early(accountIds.then((ids) => readRows(supabase, ids, readFrom, today)));
  const earlierRead = early(
    accountIds.then((ids) => Promise.all(ids.map(async (id) => [id, await readEarlierRows(supabase, id, readFrom)] as const))),
  );

  const [items, accounts, categories, balances, uploads, rows, earlier] = await Promise.all([
    itemsRead,
    accountsRead,
    categoriesRead,
    balancesRead,
    uploadsRead,
    rowsRead,
    earlierRead,
  ]);

  const entriesByItem = groupBy(balances, (row) => row.item_id);
  const uploadsByAccount = groupBy(uploads, (row) => row.account_id);
  const rowsByAccount = groupBy(rows, (row) => row.account_id);
  const earlierByAccount = new Map(earlier);

  const manualItems: ManualItemInput[] = items.map((item) => ({
    id: item.id,
    name: item.name,
    itemGroup: item.item_group,
    position: Number(item.position),
    createdAt: item.created_at,
    archivedAt: item.archived_at,
    entries: (entriesByItem.get(item.id) ?? []).map(
      (entry): ManualEntryInput => ({ asOf: entry.as_of, amountMinor: Number(entry.amount_minor) }),
    ),
  }));
  // Each account's every row up to today, oldest first: read 7 lies wholly before read 6, and each is
  // ordered by booking day.
  const withHistory: StatementAccountInput[] = accounts.map((account) => {
    const history = [...(earlierByAccount.get(account.id) ?? []), ...(rowsByAccount.get(account.id) ?? [])].map(toRow);
    return {
      id: account.id,
      // The name asked once; the same fallback as `loadUploadedAccounts` (src/lib/sosna/accounts.ts).
      name: account.display_name ?? "Sosna Bank",
      uploads: (uploadsByAccount.get(account.id) ?? []).map(
        (upload): UploadInput => ({
          id: upload.id,
          balanceMinor: Number(upload.balance_minor),
          balanceAsOf: upload.balance_as_of,
          uploadedAt: upload.uploaded_at,
        }),
      ),
      rows: history,
      oldestBookingDate: history[0]?.bookingDate ?? null,
    };
  });

  // The whole history's months, and the rows re-divided at its first year (see WHOLE HISTORY).
  const months = savingsHistoryMonths(today, manualItems, withHistory);
  const rowsFrom = savingsRowsFrom(months);
  const statementAccounts: StatementAccountInput[] = withHistory.map((account) => ({
    ...account,
    rows: account.rows.filter((row) => row.bookingDate >= rowsFrom),
    earlierRows: account.rows.filter((row) => row.bookingDate < rowsFrom),
  }));

  return {
    today,
    months,
    rowsFrom,
    manualItems,
    statementAccounts,
    interestCategoryIds: interestCategoryIds(categories),
  };
}

export interface SavingsData {
  now: Date;
  /** Warsaw `YYYY-MM-DD`. */
  today: string;
  /** Both screens' numbers: the savings screen reads every position, a detail its own `positions` entry. */
  view: SavingsView;
}

/** Everything the savings screen and a position's detail need, for this request's member. */
export async function loadSavings(): Promise<SavingsData> {
  const supabase = await createClient();
  const now = new Date();
  const today = warsawDate(now);
  const view = buildSavings(await readSavingsInput(supabase, today));
  return { now, today, view };
}
