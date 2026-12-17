import { accountCoverage, gapIdsFrom, type GapAccount } from "@shared/pairs/gaps.ts";
import { PAIRING_EARLIEST_DAY } from "@shared/pairs/match.ts";
import { readOutsideTotalsCategoryIds, SPLIT_EMBED, type TransactionRow } from "@shared/pairs/run.ts";
import type { Supabase } from "@/lib/transakcje/merchant-state";

// The own-transfer gaps (sosna spec §4.6, AC35): the I/O around `_shared/pairs/gaps.ts`. Read
// through the signed-in member's own session. Used by the month checklist (AC36), the close
// re-check (AC38) and the Transakcje filter `bez-pary=1`, so the three cannot disagree.
//
// Coverage per account kind (§4.6, S10): from the account's oldest stored row to
//   - its newest booked row, for an uploaded account (`connection_id` is null);
//   - the Warsaw day of its connection's `last_successful_sync_at`, for a synced one.
//
// A row whose category counts in no total (`categories.counts_in_totals = false`, #145 W7) is never a
// gap: the categories are read beside the rows and `findGaps` drops such a row.

const PAGE = 1000;

type Page = PromiseLike<{ data: unknown; error: { message: string } | null }>;

async function readAll<T>(what: string, query: (from: number, to: number) => Page): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await query(from, from + PAGE - 1);
    if (error) throw new Error(`${what}: ${error.message}`);
    const page = (data ?? []) as T[];
    rows.push(...page);
    if (page.length < PAGE) break;
  }
  return rows;
}

/** What the coverage reads of an account. */
export interface AccountRecord {
  id: string;
  own_number: string | null;
  connection_id: string | null;
  bank_connections: { last_successful_sync_at: string | null } | null;
}

async function edgeDay(supabase: Supabase, accountId: string, newest: boolean, bookedOnly: boolean) {
  let query = supabase.from("transactions").select("transaction_date_resolved").eq("account_id", accountId);
  if (bookedOnly) query = query.eq("status", "BOOK");
  const { data, error } = await query
    .order("transaction_date_resolved", { ascending: !newest })
    .limit(1);
  if (error) throw new Error(`transactions: ${error.message}`);
  const rows = (data ?? []) as { transaction_date_resolved: string }[];
  return rows[0]?.transaction_date_resolved ?? null;
}

async function readAccounts(supabase: Supabase): Promise<AccountRecord[]> {
  const result = await supabase
    .from("accounts")
    .select("id, own_number, connection_id, bank_connections(last_successful_sync_at)");
  if (result.error) throw new Error(`accounts: ${result.error.message}`);
  return result.data as unknown as AccountRecord[];
}

/**
 * The ids of every gap, over all months. Empty while `pairing_settings.window_days` is null.
 *
 * Two rounds (#114): the setting and the accounts together, then every account's coverage and the
 * candidate rows, pairs and breaks together (each paged by `readAll`). `accounts`, when given, is the
 * render's own unfiltered `accounts` read with these columns among its own.
 */
export async function readGapIds(
  supabase: Supabase,
  accounts: Promise<readonly AccountRecord[]> = readAccounts(supabase),
): Promise<Set<string>> {
  // Awaited below in any case; marked handled so a failed setting read cannot leave it unhandled.
  accounts.catch(() => undefined);
  const settings = await supabase.from("pairing_settings").select("window_days");
  if (settings.error) throw new Error(`pairing_settings: ${settings.error.message}`);
  const windowDays = ((settings.data ?? []) as { window_days: number | null }[])[0]?.window_days ?? null;
  if (windowDays === null) return new Set();

  const records = (await accounts).filter((a) => a.own_number !== null);
  if (records.length < 2) return new Set();

  const coverage: Promise<GapAccount[]> = Promise.all(
    records.map(async (record) => {
      const uploaded = record.connection_id === null;
      const [oldestDay, newestBookedDay] = await Promise.all([
        edgeDay(supabase, record.id, false, false),
        uploaded ? edgeDay(supabase, record.id, true, true) : null,
      ]);
      return {
        id: record.id,
        ownNumber: record.own_number,
        coverage: accountCoverage({
          uploaded,
          oldestDay,
          newestBookedDay,
          lastSuccessfulSyncAt: record.bank_connections?.last_successful_sync_at ?? null,
        }),
      };
    }),
  );
  coverage.catch(() => undefined); // awaited with the reads below

  const [rows, members, breaks, accountsCovered, outsideTotals] = await Promise.all([
    readAll<TransactionRow>("transactions", (from, to) =>
      supabase
        .from("transactions")
        .select(
          `id, account_id, status, direction, amount_minor, currency, transaction_date_resolved, category_id, counterparty_number, ${SPLIT_EMBED}`,
        )
        // Booked only: a pending hold is a pairing candidate (#141) but never a gap (§4.6 amended).
        .eq("status", "BOOK")
        .not("account_id", "is", null)
        .not("counterparty_number", "is", null)
        .gte("transaction_date_resolved", PAIRING_EARLIEST_DAY)
        .order("id", { ascending: true })
        .range(from, to),
    ),
    readAll<{ transaction_id: string }>("transaction_pair_members", (from, to) =>
      supabase.from("transaction_pair_members").select("transaction_id").order("transaction_id").range(from, to),
    ),
    readAll<{ transaction_id: string }>("transaction_pair_breaks", (from, to) =>
      supabase.from("transaction_pair_breaks").select("transaction_id").order("transaction_id").range(from, to),
    ),
    coverage,
    readOutsideTotalsCategoryIds(supabase),
  ]);

  return gapIdsFrom({
    windowDays,
    accounts: accountsCovered,
    rows,
    pairedIds: new Set(members.map((m) => m.transaction_id)),
    brokenIds: new Set(breaks.map((b) => b.transaction_id)),
    outsideTotalsCategoryIds: outsideTotals,
  });
}
