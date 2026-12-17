/**
 * Reading and validating the review file's two owner-facing columns — step
 * 3.6 of .ai/specs/2026-09-16-eb-sync-and-history-import.md (AC57).
 *
 * Pure, I/O-free: everything here operates on an already-parsed sheet
 * (a 2D array of cell values, `XLSX.utils.sheet_to_json(ws, {header:1})`'s
 * own shape) and on lookups the caller already loaded from the database —
 * no filesystem or database access of its own.
 * scripts/import-history/import-corrections.ts is the only place that
 * touches `node:fs` or Postgres for this step, and calls the two functions
 * below.
 *
 * AC57: "it shall read only the transaction id and correction columns" — the
 * two headers are located by their exact text on row 1
 * (`locateCorrectionHeaders`), and every other column in the review file
 * (status, dates, amounts, descriptions, categories) is never touched here.
 */
import { categoryFoldKey } from "./categories.ts";

export const TRANSACTION_ID_HEADER = "ID transakcji";
export const CORRECTION_HEADER = "Korekta kategorii";

/** Thrown when either required header is missing from row 1 — the whole
 * run refuses before any row is read (AC57's "a required header missing"). */
export class MissingCorrectionHeadersError extends Error {
  readonly missingHeaders: readonly string[];

  constructor(missingHeaders: readonly string[]) {
    super(`Missing required header(s): ${missingHeaders.join(", ")}`);
    this.missingHeaders = missingHeaders;
  }
}

export interface CorrectionHeaderIndexes {
  transactionIdColumnIndex: number;
  correctionColumnIndex: number;
}

/** Locates the two columns by their exact header text (trimmed, matching
 * workbook.ts's own header-matching convention) — never by a fixed column
 * position, so the review file's other columns can be reordered without
 * breaking this. */
export function locateCorrectionHeaders(headerRow: readonly unknown[]): CorrectionHeaderIndexes {
  const find = (header: string) =>
    headerRow.findIndex((cell) => typeof cell === "string" && cell.trim() === header);

  const transactionIdColumnIndex = find(TRANSACTION_ID_HEADER);
  const correctionColumnIndex = find(CORRECTION_HEADER);

  const missing: string[] = [];
  if (transactionIdColumnIndex < 0) missing.push(TRANSACTION_ID_HEADER);
  if (correctionColumnIndex < 0) missing.push(CORRECTION_HEADER);
  if (missing.length > 0) throw new MissingCorrectionHeadersError(missing);

  return { transactionIdColumnIndex, correctionColumnIndex };
}

function cellToTrimmedString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const text = typeof value === "string" ? value : String(value);
  const trimmed = text.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export interface RawCorrectionRow {
  /** 1-based, exactly as Excel shows it — the header occupies row 1, so the
   * first data row is row 2. */
  sheetRowNumber: number;
  transactionIdText: string | null;
  correctionText: string | null;
}

/**
 * Reads only the two located columns from every data row (row 2 onward). A
 * row where both are empty carries nothing this step reads and is not
 * returned at all — never inferred from any other column, which this
 * module never looks at.
 */
export function readCorrectionRows(
  dataRows: readonly (readonly unknown[])[],
  indexes: CorrectionHeaderIndexes,
): RawCorrectionRow[] {
  const rows: RawCorrectionRow[] = [];
  dataRows.forEach((row, dataRowIndex) => {
    const transactionIdText = cellToTrimmedString(row[indexes.transactionIdColumnIndex]);
    const correctionText = cellToTrimmedString(row[indexes.correctionColumnIndex]);
    if (transactionIdText === null && correctionText === null) return;
    rows.push({ sheetRowNumber: dataRowIndex + 2, transactionIdText, correctionText });
  });
  return rows;
}

const UUID_PATTERN = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

export type RefusalReason =
  | "missing_transaction_id"
  | "invalid_transaction_id"
  | "unknown_transaction_id"
  | "unknown_category";

export interface RefusalRow {
  sheetRowNumber: number;
  reason: RefusalReason;
  /** Only set for `unknown_category` — the category text as typed. AC57's
   * coordinator decision 4: "category names allowed" in the report; the
   * transaction id text is never carried on any refusal, valid or not. */
  categoryText?: string;
}

export interface ValidatedCorrection {
  sheetRowNumber: number;
  transactionId: string;
  categoryId: string;
  /** Whether this transaction already carried a category before this run —
   * the dry-run report's "change existing vs fill empty" split. */
  hadExistingCategory: boolean;
}

export interface ValidateCorrectionsResult {
  refusals: RefusalRow[];
  corrections: ValidatedCorrection[];
}

/**
 * AC57: a row with an empty correction is not a correction at all and is
 * silently skipped (not an error, not counted). Every row with a non-empty
 * correction is checked, in order, for a missing transaction id, an id that
 * is not a syntactically valid UUID, an id that does not exist in
 * `public.transactions` (`knownTransactionCategoryIds`, id -> its current
 * `category_id`, loaded by the caller), and a correction text that folds
 * (`categoryFoldKey`, case- and whitespace-insensitive) to no known
 * category (`categoryIdByFoldKey`, also loaded by the caller). Every
 * failure is collected rather than stopping at the first — AC57 asks the
 * refusal to "report each offending sheet row number", not only one.
 */
export function validateCorrectionRows(
  rows: readonly RawCorrectionRow[],
  knownTransactionCategoryIds: ReadonlyMap<string, string | null>,
  categoryIdByFoldKey: ReadonlyMap<string, string>,
): ValidateCorrectionsResult {
  const refusals: RefusalRow[] = [];
  const corrections: ValidatedCorrection[] = [];

  for (const row of rows) {
    if (row.correctionText === null) continue;

    if (row.transactionIdText === null) {
      refusals.push({ sheetRowNumber: row.sheetRowNumber, reason: "missing_transaction_id" });
      continue;
    }
    if (!UUID_PATTERN.test(row.transactionIdText)) {
      refusals.push({ sheetRowNumber: row.sheetRowNumber, reason: "invalid_transaction_id" });
      continue;
    }
    if (!knownTransactionCategoryIds.has(row.transactionIdText)) {
      refusals.push({ sheetRowNumber: row.sheetRowNumber, reason: "unknown_transaction_id" });
      continue;
    }
    const categoryId = categoryIdByFoldKey.get(categoryFoldKey(row.correctionText));
    if (categoryId === undefined) {
      refusals.push({ sheetRowNumber: row.sheetRowNumber, reason: "unknown_category", categoryText: row.correctionText });
      continue;
    }

    corrections.push({
      sheetRowNumber: row.sheetRowNumber,
      transactionId: row.transactionIdText,
      categoryId,
      hadExistingCategory: knownTransactionCategoryIds.get(row.transactionIdText) !== null,
    });
  }

  return { refusals, corrections };
}
