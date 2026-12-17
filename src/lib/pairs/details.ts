import { formatTransactionAmount, type Direction } from "@shared/money.ts";
import { looksLikeOwnTransfer } from "@shared/pairs/candidates.ts";
import { isPairableStatus, PAIRING_EARLIEST_DAY } from "@shared/pairs/match.ts";
import { toAccounts, toCandidates } from "@shared/pairs/run.ts";
import type { Supabase } from "@/lib/transakcje/merchant-state";

// What a transaction's details say about own-transfer pairs (sosna spec §4.5 „Where", AC31, S15;
// frames T4, T5). The decisions are `_shared/pairs/candidates.ts`'s (`looksLikeOwnTransfer`) and the
// database's; this reads and shapes.

/** "12.09": day and month as the frames draw a date in a line. */
export function dayMonth(day: string): string {
  return `${Number(day.slice(8, 10))}.${day.slice(5, 7)}`;
}

export interface PairPartnerView {
  /** The other side's transaction id: its details are one tap away. */
  id: string;
  accountName: string;
  /** The other side's title, as its own row would draw it. */
  title: string;
  /** "30.09" */
  date: string;
  /** Signed: `−1 000,00 zł`. */
  amount: string;
}

/**
 * - `paired`: the section PRZELEW WŁASNY with the other side and „Rozłącz" (T4);
 * - `offer`: an unpaired row that looks like an own transfer — the section with „Połącz z drugą
 *   stroną" (T5);
 * - `menu`: any other unpaired booked row or pending hold — „Połącz" in the „⋯" menu (S15);
 * - `none`: a row that cannot pair (a cash entry, an expired or paired hold, a row before 2026, a
 *   split row — split spec AC3 —, a row whose category counts in no total — #145 W6).
 *
 * A pending card hold is a pair side like a booked row (#141, AC44): it gets the same section, and
 * the hourglass on its row stays (frames T3-T6).
 */
export type PairSectionView =
  | { kind: "paired"; partner: PairPartnerView; manual: boolean }
  | { kind: "offer" }
  | { kind: "menu" }
  | { kind: "none" };

interface SideRecord {
  id: string;
  account_id: string | null;
  transaction_date_resolved: string;
  amount_minor: number;
  currency: string;
  direction: Direction;
  merchant_display: string | null;
  description_raw: string | null;
}

interface PairRecord {
  debit_id: string;
  credit_id: string;
  evidence: string;
  debit: SideRecord | null;
  credit: SideRecord | null;
}

const SIDE = "id, account_id, transaction_date_resolved, amount_minor, currency, direction, merchant_display, description_raw";

export interface PairInputs {
  supabase: Supabase;
  record: {
    id: string;
    account_id: string | null;
    status: string;
    /** #141: a pending hold (`HOLD`, `pending`) pairs like a booked row. */
    hold_state: string | null;
    direction: Direction;
    amount_minor: number;
    currency: string;
    transaction_date_resolved: string;
    category_id: string | null;
    counterparty_number: string | null;
    transaction_pair_members?: { pair_id: string } | null;
  };
  accountNames: ReadonlyMap<string, string>;
  ownTransferCategoryIds: ReadonlySet<string>;
  /** The categories with `counts_in_totals = false` (#145): a row in one cannot pair (W6). Absent is
   * none; the details screen always gives it (`src/lib/transakcje/details.ts`). */
  outsideTotalsCategoryIds?: ReadonlySet<string>;
  /** Every account's own number, from the render's own unfiltered `accounts` read when it has one
   * (#114: the table is read once); absent, read here. */
  ownNumbers?: Promise<readonly { id: string; own_number: string | null }[]>;
}

async function readOwnNumbers(supabase: Supabase): Promise<{ id: string; own_number: string | null }[]> {
  const accountsResult = await supabase.from("accounts").select("id, own_number");
  if (accountsResult.error) throw new Error(`accounts: ${accountsResult.error.message}`);
  return accountsResult.data as { id: string; own_number: string | null }[];
}

export async function pairSectionOf(input: PairInputs): Promise<PairSectionView> {
  const { supabase, record } = input;
  const outsideTotals = input.outsideTotalsCategoryIds ?? new Set<string>();
  // A booked row or a pending hold (#141, AC44; the database's PR007 refuses anything else).
  if (record.account_id === null || !isPairableStatus({ status: record.status, holdState: record.hold_state })) {
    return { kind: "none" };
  }

  if (record.transaction_pair_members != null) {
    const { data, error } = await supabase
      .from("transaction_pairs")
      .select(`debit_id, credit_id, evidence, debit:transactions!debit_id(${SIDE}), credit:transactions!credit_id(${SIDE})`)
      .or(`debit_id.eq.${record.id},credit_id.eq.${record.id}`)
      .maybeSingle();
    if (error) throw new Error(`transaction_pairs: ${error.message}`);
    const pair = data as unknown as PairRecord | null;
    const other = pair === null ? null : pair.debit_id === record.id ? pair.credit : pair.debit;
    if (pair !== null && other !== null) {
      return {
        kind: "paired",
        manual: pair.evidence === "manual",
        partner: {
          id: other.id,
          accountName:
            (other.account_id !== null ? input.accountNames.get(other.account_id) : undefined) ?? "Nieznane konto",
          title: other.merchant_display?.trim() || other.description_raw?.trim() || "Bez opisu",
          date: dayMonth(other.transaction_date_resolved),
          amount: formatTransactionAmount(other.direction, Number(other.amount_minor), other.currency),
        },
      };
    }
  }

  // „Połącz" is only offered where the database would accept the row: the 2026 floor (PR012)…
  if (record.transaction_date_resolved < PAIRING_EARLIEST_DAY) return { kind: "none" };
  // …never a row whose category counts in no total (#145 W6; PR016)…
  if (record.category_id !== null && outsideTotals.has(record.category_id)) {
    return { kind: "none" };
  }

  // …and never on a split row (split spec AC3; PR015). The accounts the offer is decided from are
  // asked for at the same time (#114); they are used only for a row that is not split.
  const ownNumbers = input.ownNumbers ?? readOwnNumbers(supabase);
  ownNumbers.catch(() => undefined); // awaited below unless the row is split
  const parts = await supabase
    .from("transaction_split_parts")
    .select("transaction_id")
    .eq("transaction_id", record.id)
    .limit(1);
  if (parts.error) throw new Error(`transaction_split_parts: ${parts.error.message}`);
  if (((parts.data ?? []) as unknown[]).length > 0) return { kind: "none" };

  const accountRows = await ownNumbers;
  const [candidate] = toCandidates(
    [{ ...record, account_id: record.account_id }],
    new Set(),
    new Set(),
    outsideTotals,
  );
  const looks =
    candidate !== undefined &&
    looksLikeOwnTransfer({
      row: candidate,
      accounts: toAccounts(accountRows),
      ownTransferCategoryIds: input.ownTransferCategoryIds,
    });
  return { kind: looks ? "offer" : "menu" };
}
