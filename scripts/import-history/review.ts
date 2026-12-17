/**
 * The owner's side-by-side review file — step 3.6 of
 * .ai/specs/2026-09-16-eb-sync-and-history-import.md (AC55, AC56).
 *
 * Pure, I/O-free, exactly like workbook.ts: everything here builds plain
 * data and, in `buildReviewWorkbook`, an in-memory SheetJS `WorkBook` object
 * — no filesystem access. scripts/import-history/index.ts is the only place
 * that turns that object into bytes (`XLSX.write`) and writes them to disk
 * (`writeFileSync`), and only after the database phase has already
 * succeeded (the coordinator's decision 1).
 *
 * `buildReviewRows` takes the data the orchestration already holds — the
 * kept spreadsheet rows classified by join.ts, the join outcome, the
 * category-application plan (apply.ts), every stored transaction, and two
 * category-name lookups — and produces one row per kept spreadsheet row
 * (AC55's "one row per kept spreadsheet row") plus one row per stored
 * transaction joined to no spreadsheet row, sorted by date (spreadsheet
 * date, else the transaction's resolved date), ties stable (the
 * coordinator's decision 2).
 *
 * `buildReviewWorkbook` turns that row list into the workbook AC55
 * describes: Polish headers and status labels, real Excel dates (`yyyy-mm-
 * dd`), amounts as signed złoty with two decimals — the only place grosze
 * are divided by 100, mirroring workbook.ts's own one-boundary rule for the
 * read side (`Math.round(value * 100)`) — and an always-empty "Korekta
 * kategorii" column. A block with nothing to show is left entirely blank
 * (no cells written for it), per AC55.
 *
 * Freeze panes are asked for by the coordinator's decision 3 but are not
 * built here: the pinned `xlsx` package (SheetJS Community Edition
 * 0.20.3) has no writer support for them — `write_ws_xml_sheetviews` in
 * node_modules/xlsx/xlsx.js only ever writes `workbookViewId` and
 * `rightToLeft`, and the two `case 'freezepanes'` / `case 'panes'` branches
 * elsewhere in that file are XLML-import branches that immediately `break`
 * with no effect on writing. Column widths are built (`!cols`), which the
 * same file's `write_ws_xml_cols` does support.
 */
import * as XLSX from "xlsx";

import type { ApplyPlanItem, ApplyPlanResult } from "./apply.ts";
import { signedTransactionAmount, type AmbiguousJoinCandidate, type ClassifiedRow, type JoinResult } from "./join.ts";

/**
 * A stored transaction, richer than join.ts's `StoredTransactionForJoin`
 * (a strict superset — every field there, plus the two below): the review
 * file's bank block needs the merchant as the bank wrote it and the bank's
 * own description text, which no earlier step in this import reads.
 */
export interface StoredTransactionForReview {
  id: string;
  transactionDateResolved: string;
  amountMinor: number;
  direction: "DBIT" | "CRDT";
  merchantKey: string | null;
  merchantDisplay: string | null;
  descriptionRaw: string | null;
  categoryId: string | null;
}

export type ReviewRowStatus =
  | "matched"
  | "ambiguous"
  | "unmatched"
  | "manual"
  | "empty_category"
  | "unreadable"
  | "bank_only";

export interface ReviewSheetBlock {
  dateIso: string;
  description: string | null;
  account: string | null;
  category: string | null;
  /** Signed grosze, or `null` for an unreadable-amount row. */
  amountMinor: number | null;
}

export interface ReviewBankBlock {
  transactionId: string;
  dateIso: string;
  /** Signed grosze (join.ts's `signedTransactionAmount`). */
  amountMinor: number;
  merchantDisplay: string | null;
  descriptionRaw: string | null;
  /** `null` when the transaction has no category — `categorySourceLabel`
   * is still `"brak"` in that case, never left unset. */
  categoryName: string | null;
  categorySourceLabel: string;
}

export interface ReviewRow {
  /** ISO `YYYY-MM-DD`, used only to order rows (decision 2) — never
   * written to a cell by itself. */
  sortDate: string;
  status: ReviewRowStatus;
  /** Set only when `status === "ambiguous"` — how many stored transactions
   * shared that row's (date, amount) key. */
  ambiguousCandidateCount: number | null;
  sheet: ReviewSheetBlock | null;
  bank: ReviewBankBlock | null;
}

export interface BuildReviewRowsParams {
  /** Every kept spreadsheet row (join.ts's `ClassifyImportRowsResult.classifiedRows`). */
  classifiedRows: readonly ClassifiedRow[];
  joinResult: JoinResult;
  /** Every transaction stored in `public.transactions` — not only the
   * joined ones, so a transaction joined to no row can still appear. */
  storedTransactions: readonly StoredTransactionForReview[];
  applyPlan: ApplyPlanResult;
  /** Fold key -> winning spelling, from step 3.1's in-memory folded
   * category list — used for a transaction categorised by this run (own
   * row or merchant pair), in both dry run and apply, since a dry run
   * never writes `public.categories` and therefore has no id to look up. */
  categoryNamesByFoldKey: ReadonlyMap<string, string>;
  /** `categories.id` -> name, for a transaction that already carried a
   * category before this run — that id is not necessarily one of the
   * fold keys above (it may predate every spreadsheet this import has ever
   * seen), so it can only be resolved against the database. */
  categoryNamesById: ReadonlyMap<string, string>;
}

/** AC55's four source labels. Applies uniformly to a joined row's
 * transaction and to a bank-only transaction — both go through the same
 * `applyPlan`/pre-existing-category logic. */
function describeCategoryOutcome(
  transaction: { id: string; categoryId: string | null },
  applyItemsByTransactionId: ReadonlyMap<string, ApplyPlanItem>,
  categoryNamesByFoldKey: ReadonlyMap<string, string>,
  categoryNamesById: ReadonlyMap<string, string>,
): { categoryName: string | null; sourceLabel: string } {
  const applied = applyItemsByTransactionId.get(transaction.id);
  if (applied) {
    return {
      categoryName: categoryNamesByFoldKey.get(applied.categoryFoldKey) ?? null,
      sourceLabel: applied.source === "own_row" ? "z arkusza" : "reguła sprzedawcy",
    };
  }
  if (transaction.categoryId !== null) {
    return { categoryName: categoryNamesById.get(transaction.categoryId) ?? null, sourceLabel: "było wcześniej" };
  }
  return { categoryName: null, sourceLabel: "brak" };
}

function bankBlockFor(
  transaction: StoredTransactionForReview,
  applyItemsByTransactionId: ReadonlyMap<string, ApplyPlanItem>,
  categoryNamesByFoldKey: ReadonlyMap<string, string>,
  categoryNamesById: ReadonlyMap<string, string>,
): ReviewBankBlock {
  const outcome = describeCategoryOutcome(transaction, applyItemsByTransactionId, categoryNamesByFoldKey, categoryNamesById);
  return {
    transactionId: transaction.id,
    dateIso: transaction.transactionDateResolved,
    amountMinor: signedTransactionAmount(transaction),
    merchantDisplay: transaction.merchantDisplay,
    descriptionRaw: transaction.descriptionRaw,
    categoryName: outcome.categoryName,
    categorySourceLabel: outcome.sourceLabel,
  };
}

/**
 * AC55: one row per kept spreadsheet row, plus one row per stored
 * transaction joined to no spreadsheet row (including one caught in an
 * ambiguous key — AC37 leaves it unjoined, so it is, by definition, joined
 * to no row), ordered by date, ties stable.
 */
export function buildReviewRows(params: BuildReviewRowsParams): ReviewRow[] {
  const { classifiedRows, joinResult, storedTransactions, applyPlan, categoryNamesByFoldKey, categoryNamesById } = params;

  const applyItemsByTransactionId = new Map(applyPlan.items.map((item) => [item.transactionId, item] as const));
  const joinedByCandidate = new Map(joinResult.joined.map((joined) => [joined.row, joined] as const));
  const ambiguousCountByCandidate = new Map(
    joinResult.ambiguous.map((entry: AmbiguousJoinCandidate) => [entry.row, entry.transactionCandidateCount] as const),
  );
  const unmatchedCandidates = new Set(joinResult.unmatched);
  const joinedTransactionIds = new Set(joinResult.joined.map((joined) => joined.transaction.id));
  // join.ts's own `JoinedRow.transaction` is typed as the narrower
  // `StoredTransactionForJoin` (it never imports review.ts's richer type),
  // even though `storedTransactions` here is the exact same object
  // `index.ts` passed into `joinRowsToTransactions` — this map recovers the
  // richer object (merchantDisplay, descriptionRaw) by id rather than
  // widening join.ts's own exported types.
  const transactionById = new Map(storedTransactions.map((transaction) => [transaction.id, transaction] as const));

  const rows: ReviewRow[] = [];

  for (const classified of classifiedRows) {
    // Every classified row is a kept row, so its date is finite by
    // construction (join.ts's classifyImportRows).
    const sortDate = classified.row.dateIso as string;
    const sheet: ReviewSheetBlock = {
      dateIso: sortDate,
      description: classified.row.descriptionRaw,
      account: classified.row.accountRaw,
      category: classified.row.category,
      amountMinor: classified.row.amountMinor,
    };

    if (classified.bucket === "manual") {
      rows.push({ sortDate, status: "manual", ambiguousCandidateCount: null, sheet, bank: null });
      continue;
    }
    if (classified.bucket === "empty_category") {
      rows.push({ sortDate, status: "empty_category", ambiguousCandidateCount: null, sheet, bank: null });
      continue;
    }
    if (classified.bucket === "unreadable") {
      rows.push({ sortDate, status: "unreadable", ambiguousCandidateCount: null, sheet, bank: null });
      continue;
    }

    // bucket === "candidate": every candidate is joined, ambiguous or
    // unmatched — join.ts's three outcomes are exhaustive and mutually
    // exclusive over its own input.
    const candidate = classified.candidate;
    if (!candidate) continue; // unreachable: "candidate" bucket always carries one

    const joined = joinedByCandidate.get(candidate);
    if (joined) {
      const transaction = transactionById.get(joined.transaction.id);
      if (!transaction) continue; // unreachable: joined.transaction came from storedTransactions itself
      rows.push({
        sortDate,
        status: "matched",
        ambiguousCandidateCount: null,
        sheet,
        bank: bankBlockFor(transaction, applyItemsByTransactionId, categoryNamesByFoldKey, categoryNamesById),
      });
      continue;
    }

    const ambiguousCount = ambiguousCountByCandidate.get(candidate);
    if (ambiguousCount !== undefined) {
      rows.push({ sortDate, status: "ambiguous", ambiguousCandidateCount: ambiguousCount, sheet, bank: null });
      continue;
    }

    if (unmatchedCandidates.has(candidate)) {
      rows.push({ sortDate, status: "unmatched", ambiguousCandidateCount: null, sheet, bank: null });
    }
  }

  for (const transaction of storedTransactions) {
    if (joinedTransactionIds.has(transaction.id)) continue;
    rows.push({
      sortDate: transaction.transactionDateResolved,
      status: "bank_only",
      ambiguousCandidateCount: null,
      sheet: null,
      bank: bankBlockFor(transaction, applyItemsByTransactionId, categoryNamesByFoldKey, categoryNamesById),
    });
  }

  // Array.prototype.sort is stable (ES2019, and Node has guaranteed this
  // for years) — decision 2's "ties stable" without any secondary key.
  return rows.sort((a, b) => (a.sortDate < b.sortDate ? -1 : a.sortDate > b.sortDate ? 1 : 0));
}

/** AC55's exact status vocabulary. The ambiguous count is interpolated
 * verbatim into the coordinator's own template — not pluralised for
 * grammatical number, which the brief's literal text does not ask for. */
export function reviewStatusLabel(status: ReviewRowStatus, ambiguousCandidateCount: number | null): string {
  switch (status) {
    case "matched":
      return "dopasowany";
    case "ambiguous":
      return `niejednoznaczny (${ambiguousCandidateCount} kandydatów)`;
    case "unmatched":
      return "bez dopasowania";
    case "manual":
      return "gotówka / bez rachunku";
    case "empty_category":
      return "pusta kategoria";
    case "unreadable":
      return "nieczytelna kwota";
    case "bank_only":
      return "tylko w banku";
  }
}

// ---------------------------------------------------------------------------
// The workbook itself (AC55, AC56's "readable by the owner only" is
// index.ts's job via writeFileSync's mode, not this pure builder's).
// ---------------------------------------------------------------------------

const HEADERS = [
  "Status",
  "Data (arkusz)",
  "Opis (arkusz)",
  "Rachunek (arkusz)",
  "Kategoria (arkusz)",
  "Kwota (arkusz)",
  "ID transakcji",
  "Data (bank)",
  "Kwota (bank)",
  "Sprzedawca",
  "Opis (bank)",
  "Kategoria po imporcie",
  "Źródło kategorii",
  "Korekta kategorii",
] as const;

const SHEET_NAME = "Przegląd importu";

/** A real Excel date cell (type `d`), formatted `yyyy-mm-dd` — decision 3.
 * Built from the ISO string's own components, in UTC, matching
 * workbook.ts's own `excelSerialToIsoDate` convention of never consulting
 * the runtime's local timezone. */
function dateCell(isoDate: string): XLSX.CellObject {
  const [year, month, day] = isoDate.split("-").map(Number);
  return { t: "d", v: new Date(Date.UTC(year as number, (month as number) - 1, day as number)), z: "yyyy-mm-dd" };
}

/** Signed grosze -> a number cell in złoty with two decimals — the only
 * division by 100 in this module, at this one output boundary (decision 3;
 * the doc comment above spells out the read-side mirror of this rule). */
function moneyCell(signedAmountMinor: number): XLSX.CellObject {
  return { t: "n", v: signedAmountMinor / 100, z: "0.00" };
}

function textCell(value: string): XLSX.CellObject {
  return { t: "s", v: value };
}

/**
 * Builds the workbook AC55 describes from an already-ordered row list.
 * A block with nothing to show (`sheet`/`bank` `null`, or an individual
 * field within one being `null`) leaves every one of its cells unwritten —
 * genuinely blank in the spreadsheet, not an empty string.
 */
export function buildReviewWorkbook(rows: readonly ReviewRow[]): XLSX.WorkBook {
  const worksheet: XLSX.WorkSheet = {};

  HEADERS.forEach((header, columnIndex) => {
    worksheet[XLSX.utils.encode_cell({ r: 0, c: columnIndex })] = textCell(header);
  });

  rows.forEach((row, rowIndex) => {
    const excelRow = rowIndex + 1; // row 0 is the header
    const set = (columnIndex: number, cell: XLSX.CellObject | null) => {
      if (cell === null) return;
      worksheet[XLSX.utils.encode_cell({ r: excelRow, c: columnIndex })] = cell;
    };

    set(0, textCell(reviewStatusLabel(row.status, row.ambiguousCandidateCount)));

    if (row.sheet) {
      set(1, dateCell(row.sheet.dateIso));
      set(2, row.sheet.description !== null ? textCell(row.sheet.description) : null);
      set(3, row.sheet.account !== null ? textCell(row.sheet.account) : null);
      set(4, row.sheet.category !== null ? textCell(row.sheet.category) : null);
      set(5, row.sheet.amountMinor !== null ? moneyCell(row.sheet.amountMinor) : null);
    }

    if (row.bank) {
      set(6, textCell(row.bank.transactionId));
      set(7, dateCell(row.bank.dateIso));
      set(8, moneyCell(row.bank.amountMinor));
      set(9, row.bank.merchantDisplay !== null ? textCell(row.bank.merchantDisplay) : null);
      set(10, row.bank.descriptionRaw !== null ? textCell(row.bank.descriptionRaw) : null);
      set(11, row.bank.categoryName !== null ? textCell(row.bank.categoryName) : null);
      set(12, textCell(row.bank.categorySourceLabel));
    }
    // Column 13 ("Korekta kategorii") is always left blank — the owner's
    // column, AC57 reads it back.
  });

  worksheet["!ref"] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: rows.length, c: HEADERS.length - 1 } });
  worksheet["!cols"] = [
    { wch: 24 }, // Status
    { wch: 12 }, // Data (arkusz)
    { wch: 32 }, // Opis (arkusz)
    { wch: 20 }, // Rachunek (arkusz)
    { wch: 22 }, // Kategoria (arkusz)
    { wch: 12 }, // Kwota (arkusz)
    { wch: 38 }, // ID transakcji (UUID)
    { wch: 12 }, // Data (bank)
    { wch: 12 }, // Kwota (bank)
    { wch: 26 }, // Sprzedawca
    { wch: 32 }, // Opis (bank)
    { wch: 22 }, // Kategoria po imporcie
    { wch: 18 }, // Źródło kategorii
    { wch: 22 }, // Korekta kategorii
  ];

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, SHEET_NAME);
  return workbook;
}
