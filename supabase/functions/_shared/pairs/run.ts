/**
 * The run of own-transfer pairing (.ai/specs/2026-10-03-sosna-upload-and-own-transfer-pairs.md
 * §4.5, AC26, AC27): read the switch, read every candidate, plan with `planOwnTransferPairs`,
 * write with the `apply_own_transfer_pairs` RPC (migration 20261004160000). One copy for both
 * runtimes: the sync (Deno, `service_role`) and `src/` (Node, the member's session) pass their
 * own supabase-js client; this file imports nothing from it, only a structural subset of it.
 *
 * `runOwnTransferPairing` THROWS on any read or write failure. Its callers are the sync, an
 * upload and a category pick, and each wraps the call in its own try/catch with a fixed log
 * message: a failed run never fails its caller (AC27), and the next run reads every unpaired
 * candidate again, so it pairs what this one missed.
 *
 * Pure parts (`toCandidates`, `toAccounts`) are exported for tests; the rest is I/O.
 *
 * A split transaction (split spec AC3, §6a.7) is never a candidate: every candidate read embeds
 * its extra parts (`SPLIT_EMBED`), and `isSplit` rows are left out before planning, in the I/O
 * layer — the pure planner is unchanged. The database's pair guard refuses one anyway
 * (`own_transfer_pair_problem`, migration 20261009100000); leaving them out here keeps the plan
 * to pairs it would accept.
 *
 * A row whose category counts in no total (`categories.counts_in_totals = false`, #145 W6) is never a
 * candidate either: `toCandidates` marks it from the categories read beside the rows, and the pure
 * planner drops it (`match.ts` `isOutsideTotalsCategory`); the database refuses one anyway.
 */
import {
  PAIRING_EARLIEST_DAY,
  planOwnTransferPairs,
  type HouseholdAccount,
  type PairCandidate,
  type PlannedPair,
} from "./match.ts";
import type { Direction } from "../money.ts";

/** What a supabase-js query yields once awaited. */
interface PairingResult {
  data: unknown;
  error: { code?: string; message: string } | null;
}

/**
 * The part of a supabase-js client this run uses. `from` is left loose on purpose: the real
 * builder's generic chain is not worth restating, and every read below is checked at runtime.
 */
export interface PairingClient {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  from(table: string): any;
  rpc(fn: string, args: Record<string, unknown>): PromiseLike<PairingResult>;
}

/** PostgREST answers at most 1000 rows a request. */
const PAGE = 1000;
/** Pairs per RPC call: a call is one transaction. */
const PAIRS_PER_CALL = 200;

export interface TransactionRow {
  id: string;
  account_id: string;
  status: string;
  /** `transactions.hold_state` (#141): a pending hold is a candidate. Absent when not read. */
  hold_state?: string | null;
  direction: string;
  amount_minor: number;
  currency: string;
  transaction_date_resolved: string;
  category_id: string | null;
  counterparty_number: string | null;
  /** The row's extra parts, when the read embedded them (`SPLIT_EMBED`). */
  transaction_split_parts?: readonly { transaction_id: string }[] | null;
}

/** Appended to a transactions `select`: the row's extra parts (split spec), so a reader can tell a
 * split row in the same read. Only emptiness is looked at, so the embed's order does not matter. */
export const SPLIT_EMBED = "transaction_split_parts(transaction_id)";

/** True when the row, read with `SPLIT_EMBED`, has at least one extra part: it is split, and a
 * split row is never a pairing candidate nor a gap (split spec AC3). */
export function isSplit(row: Pick<TransactionRow, "transaction_split_parts">): boolean {
  return (row.transaction_split_parts?.length ?? 0) > 0;
}

/**
 * `outsideTotalsCategoryIds`: the ids of every category with `counts_in_totals = false` (#145); a row
 * in one is marked `categoryOutsideTotals`, which no pairing rule accepts. Required, so a reader
 * cannot forget it and let such a row pair.
 */
export function toCandidates(
  rows: readonly TransactionRow[],
  pairedIds: ReadonlySet<string>,
  brokenIds: ReadonlySet<string>,
  outsideTotalsCategoryIds: ReadonlySet<string>,
): PairCandidate[] {
  return rows.map((row) => ({
    id: row.id,
    accountId: row.account_id,
    status: row.status,
    holdState: row.hold_state ?? null,
    direction: row.direction as Direction,
    amountMinor: Number(row.amount_minor),
    currency: row.currency,
    resolvedDate: row.transaction_date_resolved,
    categoryId: row.category_id,
    counterpartyNumber: row.counterparty_number,
    paired: pairedIds.has(row.id),
    brokenByMember: brokenIds.has(row.id),
    categoryOutsideTotals: row.category_id !== null && outsideTotalsCategoryIds.has(row.category_id),
  }));
}

/** The ids of every category whose rows count in no total (`categories.counts_in_totals = false`,
 * #145), read in pages (known trap 4). Thrown on failure, as every read of the run. */
export async function readOutsideTotalsCategoryIds(client: PairingClient): Promise<Set<string>> {
  const rows = await readAll<{ id: string }>(client, "categories", (from, to) =>
    client
      .from("categories")
      .select("id")
      .eq("counts_in_totals", false)
      .order("id", { ascending: true })
      .range(from, to),
  );
  return new Set(rows.map((row) => row.id));
}

export function toAccounts(rows: readonly { id: string; own_number: string | null }[]): HouseholdAccount[] {
  return rows.map((row) => ({ id: row.id, ownNumber: row.own_number }));
}

async function readAll<T>(
  client: PairingClient,
  what: string,
  query: (from: number, to: number) => PromiseLike<PairingResult>,
): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await query(from, from + PAGE - 1);
    if (error) throw new Error(`pairing: failed to read ${what}`);
    const page = (data ?? []) as T[];
    rows.push(...page);
    if (page.length < PAGE) break;
  }
  return rows;
}

export interface PairingRunResult {
  /** False when pairing is off (switch off or window unset): nothing was read or written. */
  ran: boolean;
  formed: number;
}

/**
 * `runId` (#171): when given, every pair this run inserts is stamped with it
 * (`transaction_pairs.formed_run`, migration 20261029130000), so a caller can tell the pairs its own
 * run formed from the ones another run formed meanwhile. The result is unchanged.
 */
export async function runOwnTransferPairing(
  client: PairingClient,
  runId?: string,
): Promise<PairingRunResult> {
  const settings = await client.from("pairing_settings").select("enabled, window_days");
  if (settings.error) throw new Error("pairing: failed to read the switch");
  const row = ((settings.data ?? []) as { enabled: boolean; window_days: number | null }[])[0];
  if (row === undefined || row.enabled !== true || row.window_days === null) {
    return { ran: false, formed: 0 };
  }
  const windowDays = Number(row.window_days);

  const transactions = await readAll<TransactionRow>(client, "transactions", (from, to) =>
    client
      .from("transactions")
      .select(
        `id, account_id, status, hold_state, direction, amount_minor, currency, transaction_date_resolved, category_id, counterparty_number, ${SPLIT_EMBED}`,
      )
      // #141 (AC43): booked rows and pending holds — the visibility rule's own filter
      // (`src/lib/transakcje/visibility.ts`); an expired or paired hold is never read.
      .or("status.eq.BOOK,hold_state.eq.pending")
      .not("account_id", "is", null)
      .gte("transaction_date_resolved", PAIRING_EARLIEST_DAY)
      .order("id", { ascending: true })
      .range(from, to),
  );
  const members = await readAll<{ transaction_id: string }>(client, "pair members", (from, to) =>
    client
      .from("transaction_pair_members")
      .select("transaction_id")
      .order("transaction_id", { ascending: true })
      .range(from, to),
  );
  const breaks = await readAll<{ transaction_id: string }>(client, "pair breaks", (from, to) =>
    client
      .from("transaction_pair_breaks")
      .select("transaction_id")
      .order("transaction_id", { ascending: true })
      .range(from, to),
  );
  const accounts = await readAll<{ id: string; own_number: string | null }>(client, "accounts", (from, to) =>
    client.from("accounts").select("id, own_number").order("id", { ascending: true }).range(from, to),
  );
  const categories = await readAll<{ id: string }>(client, "categories", (from, to) =>
    client
      .from("categories")
      .select("id")
      .eq("is_own_transfer", true)
      .order("id", { ascending: true })
      .range(from, to),
  );
  const outsideTotals = await readOutsideTotalsCategoryIds(client);

  const planned: PlannedPair[] = planOwnTransferPairs({
    candidates: toCandidates(
      transactions.filter((transaction) => !isSplit(transaction)),
      new Set(members.map((m) => m.transaction_id)),
      new Set(breaks.map((b) => b.transaction_id)),
      outsideTotals,
    ),
    accounts: toAccounts(accounts),
    ownTransferCategoryIds: new Set(categories.map((c) => c.id)),
    windowDays,
  });

  let formed = 0;
  for (let i = 0; i < planned.length; i += PAIRS_PER_CALL) {
    const { data, error } = await client.rpc("apply_own_transfer_pairs", {
      p_pairs: planned.slice(i, i + PAIRS_PER_CALL),
      ...(runId === undefined ? {} : { p_run: runId }),
    });
    // Only a code travels: an error's message can quote a row.
    if (error) throw new Error(`pairing: apply_own_transfer_pairs failed (${error.code ?? "no code"})`);
    formed += Number(data ?? 0);
  }
  return { ran: true, formed };
}
