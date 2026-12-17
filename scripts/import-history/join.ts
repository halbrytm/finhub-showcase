/**
 * Joining spreadsheet rows onto stored transactions — step 3.2 of
 * .ai/specs/2026-09-16-eb-sync-and-history-import.md (AC22, AC37).
 *
 * Pure, I/O-free: everything here operates on plain data already read out of
 * the workbook (workbook.ts's `ImportRow`) and already loaded from
 * `public.transactions` (scripts/import-history/index.ts, the only place
 * that touches Postgres — including in a dry run, which the coordinator's
 * brief now requires to connect read-only, because this step needs the
 * stored transactions to join against).
 *
 * Two responsibilities:
 *  - `classifyImportRows` turns every physical row read from the spreadsheet
 *    into the buckets spec §4/§7.3 and the coordinator's brief describe:
 *    kept (dated 2026-01-01 or later) vs not; and, of the kept rows —
 *    checked in this order, so the three exclusions never overlap — manual
 *    (no linked account: the owner's own hand-entered cash rows), empty
 *    category, unreadable (amount not a finite number; the row's date is
 *    already known finite, having passed the kept test), and finally
 *    joinable.
 *  - `joinRowsToTransactions` matches those candidates against stored
 *    transactions by (`transaction_date_resolved`, signed amount) — AC22 —
 *    and rejects every ambiguous key on both sides — AC37.
 */
import { categoryFoldKey } from "./categories.ts";
import type { ImportRow } from "./workbook.ts";

/** Spec §4/§7.3: "keeps rows dated 2026-01-01 or later". Distinct from
 * AC7's normalisation window, which happens to be the same date for an
 * unrelated reason (Lazur's rolling fetch window vs the app's own display
 * history) — not reused from there on purpose, so the two can diverge
 * without this import silently following a change meant for the sync. */
export const IMPORT_WINDOW_START_DATE_ISO = "2026-01-01";

/**
 * One spreadsheet row that survived every earlier exclusion and is a
 * candidate to be joined onto a stored transaction. `categoryFoldKey` is
 * already folded (categories.ts's `categoryFoldKey`), never the raw
 * spreadsheet spelling — matching the folded category list step 3.1 builds
 * by key rather than by database id, per the coordinator's decision 1: a
 * dry run has no database id to compare against, only the in-memory folded
 * list.
 */
export interface JoinCandidateRow {
  transactionDateResolved: string;
  signedAmountMinor: number;
  categoryFoldKey: string;
}

/**
 * Step 3.6's review file (AC55) needs, for every kept spreadsheet row, which
 * bucket it fell into and — for a joinable one — the exact `JoinCandidateRow`
 * object `joinRowsToTransactions` below will resolve, so its outcome can be
 * found by reference rather than by recomputing the join key a second time.
 * `row` carries the original cell values (workbook.ts's `ImportRow`) for the
 * review file's spreadsheet-side display columns.
 */
export interface ClassifiedRow {
  row: ImportRow;
  bucket: "manual" | "empty_category" | "unreadable" | "candidate";
  /** Set only when `bucket === "candidate"` — `null` otherwise. */
  candidate: JoinCandidateRow | null;
}

/**
 * A stored transaction, exactly the columns the coordinator's decision 4
 * names: id, transaction_date_resolved, amount_minor, direction,
 * merchant_key — plus category_id, which this module never reads itself but
 * step 3.4 needs, so it travels through the joined result rather than being
 * re-fetched a second time.
 */
export interface StoredTransactionForJoin {
  id: string;
  transactionDateResolved: string;
  amountMinor: number;
  direction: "DBIT" | "CRDT";
  merchantKey: string | null;
  categoryId: string | null;
}

export interface JoinedRow {
  row: JoinCandidateRow;
  transaction: StoredTransactionForJoin;
}

/** One candidate row caught in an ambiguous key (AC37), paired with how many
 * stored transactions shared that key — step 3.6's review file turns this
 * into its "niejednoznaczny (N kandydatów)" status. */
export interface AmbiguousJoinCandidate {
  row: JoinCandidateRow;
  transactionCandidateCount: number;
}

export interface JoinResult {
  /** One entry per (row, transaction) pair matched 1:1. */
  joined: JoinedRow[];
  /** Rows whose key matched no stored transaction at all. */
  unmatchedRowCount: number;
  /** Rows whose key matched at least one transaction, but the key held more
   * than one row or more than one transaction (AC37) — neither side is
   * joined. */
  ambiguousRowCount: number;
  /** Among the ambiguous keys, those whose every candidate transaction
   * shares one non-null merchant key — how often the same merchant, day and
   * amount repeat (the owner's own question, decision 4). */
  ambiguousKeysSharingOneMerchantCount: number;
  /** Step 3.6 (AC55): the exact `JoinCandidateRow` references counted in
   * `unmatchedRowCount`, so the review file can find each one's outcome by
   * identity rather than recomputing the join key. */
  unmatched: JoinCandidateRow[];
  /** Step 3.6 (AC55): the exact `JoinCandidateRow` references counted in
   * `ambiguousRowCount`, each with its key's candidate-transaction count. */
  ambiguous: AmbiguousJoinCandidate[];
}

export interface ClassifyImportRowsResult {
  /** Rows whose date is not a finite number — outside `keptCount`. */
  undatedCount: number;
  keptCount: number;
  manualCount: number;
  emptyCategoryCount: number;
  unreadableCount: number;
  candidates: JoinCandidateRow[];
  /** One entry per kept row (`keptCount` of them), in the order they were
   * read — step 3.6's review file (AC55) builds its spreadsheet-side rows
   * from this rather than from the four counts above. */
  classifiedRows: ClassifiedRow[];
}

/**
 * Spec §4/§7.3's row-scoping, in the priority order the coordinator's brief
 * (decision 3) lists: a kept row (`dateIso` readable and no earlier than
 * `keptFromDateIso`) is checked, in order, for being manual, for an empty
 * category, and for being otherwise unreadable (its amount is not a finite
 * number — its date is already known finite, having passed the kept test).
 * Only what remains is a join candidate, so the four counts this returns
 * are mutually exclusive and sum to `keptCount`.
 *
 * A row whose own date is not a finite number cannot be compared against
 * the window boundary at all, so it is not kept — but it is counted in
 * `undatedCount`, never folded silently into "dated before the window".
 * Added by /cto after review: if the spreadsheet's dates ever arrive as
 * text, every row would otherwise vanish from the join with a report that
 * looks like an old file rather than a broken one.
 */
export function classifyImportRows(
  rows: readonly ImportRow[],
  keptFromDateIso: string = IMPORT_WINDOW_START_DATE_ISO,
): ClassifyImportRowsResult {
  let undatedCount = 0;
  let keptCount = 0;
  let manualCount = 0;
  let emptyCategoryCount = 0;
  let unreadableCount = 0;
  const candidates: JoinCandidateRow[] = [];
  const classifiedRows: ClassifiedRow[] = [];

  for (const row of rows) {
    if (row.dateIso === null) {
      undatedCount++;
      continue;
    }
    if (row.dateIso < keptFromDateIso) continue;
    keptCount++;

    if (row.isManual) {
      manualCount++;
      classifiedRows.push({ row, bucket: "manual", candidate: null });
      continue;
    }
    if (row.category === null) {
      emptyCategoryCount++;
      classifiedRows.push({ row, bucket: "empty_category", candidate: null });
      continue;
    }
    if (row.amountMinor === null) {
      unreadableCount++;
      classifiedRows.push({ row, bucket: "unreadable", candidate: null });
      continue;
    }

    const candidate: JoinCandidateRow = {
      transactionDateResolved: row.dateIso,
      signedAmountMinor: row.amountMinor,
      categoryFoldKey: categoryFoldKey(row.category),
    };
    candidates.push(candidate);
    classifiedRows.push({ row, bucket: "candidate", candidate });
  }

  return { undatedCount, keptCount, manualCount, emptyCategoryCount, unreadableCount, candidates, classifiedRows };
}

/** R02/AC2: a transaction's own amount is unsigned, direction lives in
 * `credit_debit_indicator`. The join key needs a signed figure to compare
 * against the spreadsheet's already-signed `#Kwota` (decision 4): positive
 * for CRDT, negative for DBIT. Exported for step 3.6's review file, which
 * needs the same signed figure for its bank-side "Kwota (bank)" column. */
export function signedTransactionAmount(transaction: StoredTransactionForJoin): number {
  return transaction.direction === "CRDT" ? transaction.amountMinor : -transaction.amountMinor;
}

/** `\u0000` cannot occur inside an ISO date string or the decimal text of an
 * integer, so two distinct (date, amount) pairs can never collide onto the
 * same key string. */
function joinKey(dateResolved: string, signedAmountMinor: number): string {
  return `${dateResolved}\u0000${signedAmountMinor}`;
}

/**
 * AC22: matches on (`transaction_date_resolved`, signed amount) only, never
 * booking date. AC37: a key claimed by more than one row, or matching more
 * than one transaction, joins neither side and is counted as ambiguous. A
 * key with no transaction at all counts every row in it as unmatched
 * instead — there being no transaction to disagree about is not ambiguity.
 */
export function joinRowsToTransactions(
  rows: readonly JoinCandidateRow[],
  transactions: readonly StoredTransactionForJoin[],
): JoinResult {
  const rowsByKey = new Map<string, JoinCandidateRow[]>();
  for (const row of rows) {
    const key = joinKey(row.transactionDateResolved, row.signedAmountMinor);
    const bucket = rowsByKey.get(key);
    if (bucket) bucket.push(row);
    else rowsByKey.set(key, [row]);
  }

  const transactionsByKey = new Map<string, StoredTransactionForJoin[]>();
  for (const transaction of transactions) {
    const key = joinKey(transaction.transactionDateResolved, signedTransactionAmount(transaction));
    const bucket = transactionsByKey.get(key);
    if (bucket) bucket.push(transaction);
    else transactionsByKey.set(key, [transaction]);
  }

  const joined: JoinedRow[] = [];
  let unmatchedRowCount = 0;
  let ambiguousRowCount = 0;
  let ambiguousKeysSharingOneMerchantCount = 0;
  const unmatched: JoinCandidateRow[] = [];
  const ambiguous: AmbiguousJoinCandidate[] = [];

  for (const [key, keyRows] of rowsByKey) {
    const keyTransactions = transactionsByKey.get(key) ?? [];

    if (keyTransactions.length === 0) {
      unmatchedRowCount += keyRows.length;
      unmatched.push(...keyRows);
      continue;
    }

    if (keyRows.length === 1 && keyTransactions.length === 1) {
      joined.push({ row: keyRows[0]!, transaction: keyTransactions[0]! });
      continue;
    }

    ambiguousRowCount += keyRows.length;
    for (const row of keyRows) ambiguous.push({ row, transactionCandidateCount: keyTransactions.length });
    const firstMerchantKey = keyTransactions[0]!.merchantKey;
    const shareOneMerchant =
      firstMerchantKey !== null &&
      keyTransactions.every((transaction) => transaction.merchantKey === firstMerchantKey);
    if (shareOneMerchant) ambiguousKeysSharingOneMerchantCount++;
  }

  return {
    joined,
    unmatchedRowCount,
    ambiguousRowCount,
    ambiguousKeysSharingOneMerchantCount,
    unmatched,
    ambiguous,
  };
}
