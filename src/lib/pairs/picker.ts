import { createClient } from "@/lib/supabase/server";
import { formatTransactionAmount, type Direction } from "@shared/money.ts";
import { findLinkCandidates } from "@shared/pairs/candidates.ts";
import { isPairableStatus, PAIRING_EARLIEST_DAY } from "@shared/pairs/match.ts";
import { isSplit, SPLIT_EMBED, toCandidates, type TransactionRow } from "@shared/pairs/run.ts";
import { visibleTransactions } from "@/lib/transakcje/visibility";
import { loadChoices } from "@/lib/transakcje/data";
import { dayMonth } from "./details";
import { factsContext, type UsageContext } from "@/lib/usage/transaction";

// What the „Połącz z drugą stroną" screen reads (sosna spec AC33, frame T6): the row, and exactly the
// candidates `_shared/pairs/candidates.ts` names for it — another household account, the same amount
// and currency, the opposite direction, within the window, rows a member broke included. The query
// below only narrows what is read; `findLinkCandidates` decides. A pending card hold is a candidate
// and may open the screen itself (#141, AC44): both reads use the visibility filter. A row whose
// category counts in no total (#145 W6) cannot be paired: it opens no screen and is no candidate.

const PAGE = 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COLUMNS = `id, account_id, status, hold_state, direction, amount_minor, currency, transaction_date_resolved, category_id, counterparty_number, merchant_display, description_raw, transaction_pair_members(pair_id), ${SPLIT_EMBED}`;

interface PickerRecord extends TransactionRow {
  merchant_display: string | null;
  description_raw: string | null;
  transaction_pair_members: { pair_id: string } | null;
}

export interface PickerRow {
  id: string;
  title: string;
  /** "12.09" */
  date: string;
  accountName: string;
  /** Signed: `−1 000,00 zł`. */
  amount: string;
  /** A pending card hold (#141): drawn with the list's hourglass (RowAmount). */
  pending: boolean;
}

export interface PickerView {
  row: PickerRow;
  /** `YYYY-MM`: the row's month, where „back" goes when no screen was named. */
  month: string;
  /** The row's own direction: a `DBIT` row looks for inflows (wpływy), a `CRDT` row for outflows. */
  direction: Direction;
  /** `null` while pairing is not set up: there is nothing to match within. */
  windowDays: number | null;
  candidates: PickerRow[];
  /** §2 „Transaction context" of the row (#229), for `flow_ended` `pair`: coarse buckets and slugs only. `tx_new` is
   * left out: this screen does not read which rows are new. */
  usageContext?: UsageContext;
}

function day(value: string, delta: number): string {
  const [year, month, date] = value.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, date + delta)).toISOString().slice(0, 10);
}

/** `null` when the id is not a uuid, names no row the member may see, or names a row that cannot be paired
 * (a split row among them, split spec AC3; a row whose category counts in no total, #145 W6). Neither
 * is ever a candidate. */
export async function loadPicker(id: string): Promise<PickerView | null> {
  if (!UUID.test(id)) return null;
  const supabase = await createClient();

  const { data, error } = await visibleTransactions(
    supabase.from("transactions").select(COLUMNS).eq("id", id),
  ).maybeSingle();
  if (error) throw new Error(`transaction: ${error.message}`);
  if (data === null) return null;
  const record = data as unknown as PickerRecord;
  if (
    record.account_id === null ||
    !isPairableStatus({ status: record.status, holdState: record.hold_state ?? null }) ||
    record.transaction_date_resolved < PAIRING_EARLIEST_DAY
  ) {
    return null;
  }
  if (isSplit(record)) return null;

  const settings = await supabase.from("pairing_settings").select("window_days");
  if (settings.error) throw new Error(`pairing_settings: ${settings.error.message}`);
  const windowDays = ((settings.data ?? []) as { window_days: number | null }[])[0]?.window_days ?? null;

  const { accounts, categories } = await loadChoices(supabase);
  const outsideTotals = new Set(categories.filter((c) => c.countsInTotals === false).map((c) => c.id));
  if (record.category_id !== null && outsideTotals.has(record.category_id)) return null;
  const names = new Map(accounts.map((account) => [account.id, account.name]));
  const opposite: Direction = record.direction === "DBIT" ? "CRDT" : "DBIT";
  const toRow = (r: PickerRecord): PickerRow => ({
    id: r.id,
    title: r.merchant_display?.trim() || r.description_raw?.trim() || "Bez opisu",
    date: dayMonth(r.transaction_date_resolved),
    accountName: (r.account_id !== null ? names.get(r.account_id) : undefined) ?? "Nieznane konto",
    amount: formatTransactionAmount(r.direction as Direction, Number(r.amount_minor), r.currency),
    pending: r.status === "HOLD" && r.hold_state === "pending",
  });

  let candidates: PickerRow[] = [];
  if (windowDays !== null) {
    // Read in pages: PostgREST answers at most 1000 rows per request, and AC33 says "exactly the
    // candidates", so a crowded window must not lose its tail silently.
    const others: PickerRecord[] = [];
    for (let from = 0; ; from += PAGE) {
      const found = await visibleTransactions(supabase.from("transactions").select(COLUMNS))
        .eq("direction", opposite)
        .eq("amount_minor", record.amount_minor)
        .eq("currency", record.currency)
        .not("account_id", "is", null)
        .neq("account_id", record.account_id)
        .gte("transaction_date_resolved", day(record.transaction_date_resolved, -windowDays))
        .lte("transaction_date_resolved", day(record.transaction_date_resolved, windowDays))
        .order("id", { ascending: true })
        .range(from, from + PAGE - 1);
      if (found.error) throw new Error(`transactions: ${found.error.message}`);
      const page = found.data as unknown as PickerRecord[];
      others.push(...page);
      if (page.length < PAGE) break;
    }
    const unsplit = others.filter((other) => !isSplit(other));
    const byId = new Map(unsplit.map((other) => [other.id, other]));
    const pairedIds = new Set(unsplit.filter((o) => o.transaction_pair_members != null).map((o) => o.id));
    const all = toCandidates(unsplit, pairedIds, new Set(), outsideTotals);
    const [self] = toCandidates(
      [record],
      new Set(record.transaction_pair_members != null ? [record.id] : []),
      new Set(),
      outsideTotals,
    );
    if (self !== undefined) {
      candidates = findLinkCandidates({ row: self, others: all, windowDays })
        .map((candidate) => byId.get(candidate.id))
        .filter((r): r is PickerRecord => r !== undefined)
        .map(toRow);
    }
  }

  const usageContext = factsContext({
    direction: record.direction as Direction,
    amountMinor: Number(record.amount_minor),
    currency: record.currency,
    accountColour: accounts.find((account) => account.id === record.account_id)?.colour ?? "unknown",
    pending: record.status === "HOLD" && record.hold_state === "pending",
    colorGroup: categories.find((category) => category.id === record.category_id)?.colorGroup ?? null,
    resolvedDate: record.transaction_date_resolved,
  });
  return { row: toRow(record), month: record.transaction_date_resolved.slice(0, 7), direction: record.direction as Direction, windowDays, candidates, usageContext };
}
