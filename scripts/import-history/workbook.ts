/**
 * Reading rows out of an already-parsed spreadsheet workbook, for the
 * history import (step 3.1 of
 * .ai/specs/2026-09-16-eb-sync-and-history-import.md, AC21, AC26, AC41).
 *
 * Pure, I/O-free: everything here operates on a `WorkBook`/`WorkSheet`
 * object already produced by `XLSX.read` — no filesystem access, no
 * `XLSX.readFile`. `scripts/import-history/index.ts` is the only place that
 * touches `node:fs` or a path (per AGENTS.md's split between domain logic
 * and thin I/O wrappers, applied here to a script rather than to
 * `supabase/functions/_shared/`).
 *
 * The file contract (spec §7.3, "The file it reads", gitignored so it is
 * stated here rather than read from the real file — which this module never
 * does): one sheet per year named exactly `Lista transakcji YYYY`; any other
 * sheet name is ignored. Header row 1 carries
 * `#Data operacji | #Opis operacji | #Rachunek | #Kategoria | #Kwota | Miesiąc`
 * — `Miesiąc` is a formula column and is never read (N15). Dates are Excel
 * serial numbers.
 */
import * as XLSX from "xlsx";

import type { CategoryOccurrence } from "./categories.ts";

/** The five headers a matching sheet must carry on row 1 (this step reads
 * only `#Data operacji` and `#Kategoria`, but all five are validated: a
 * sheet missing any of them has a taxonomy the later join steps cannot
 * trust either, so the whole import refuses now rather than partway through
 * a later step). `Miesiąc` is deliberately not in this list. */
export const REQUIRED_HEADERS = ["#Data operacji", "#Opis operacji", "#Rachunek", "#Kategoria", "#Kwota"] as const;

const SHEET_NAME_PATTERN = /^Lista transakcji (\d{4})$/;

export interface MatchedSheet {
  name: string;
  year: number;
}

/** Every sheet name matching exactly `Lista transakcji YYYY`, with its year
 * parsed out — every other sheet name is silently not returned, which is
 * what "any other sheet is ignored" means in practice. Sorted by year
 * ascending, so reading order (and therefore the report and the write) does
 * not depend on the order sheets happen to appear in the workbook. */
export function matchingSheets(sheetNames: readonly string[]): MatchedSheet[] {
  const matches: MatchedSheet[] = [];
  for (const name of sheetNames) {
    const match = SHEET_NAME_PATTERN.exec(name);
    if (match) {
      const yearText = match[1];
      if (yearText) matches.push({ name, year: Number(yearText) });
    }
  }
  return matches.sort((a, b) => a.year - b.year);
}

/** Thrown when a matching sheet's header row does not carry every one of
 * `REQUIRED_HEADERS`. Names the sheet and every missing header, so the
 * script's refusal message can do the same (decision 4). */
export class MissingSheetHeadersError extends Error {
  // Not TypeScript parameter properties: Node's own type-stripping (used to
  // run this script directly, e.g. `node scripts/import-history/index.ts`)
  // does not support that syntax, only plain fields assigned in the body.
  readonly sheetName: string;
  readonly missingHeaders: readonly string[];

  constructor(sheetName: string, missingHeaders: readonly string[]) {
    super(`Sheet "${sheetName}" is missing required header(s): ${missingHeaders.join(", ")}`);
    this.sheetName = sheetName;
    this.missingHeaders = missingHeaders;
  }
}

/**
 * Everything steps 3.2-3.4 (spec §7.3, the coordinator's brief 2026-09-24)
 * need from one physical row, beyond the category occurrence step 3.1
 * already reads. `#Opis operacji` is still never read — the join key is
 * (date, amount) only (AC22), and a row that survives to be joined already
 * has a clean merchant from the bank side (spec §3, "out of scope": no
 * second parser guessing a merchant from the spreadsheet's own text).
 */
export interface ImportRow {
  /** ISO `YYYY-MM-DD`, computed from the Excel serial in `#Data operacji`
   * under the 1900 date system (day 0 is 1899-12-30 — not 1900-01-01, which
   * is what already absorbs the spreadsheet format's fictitious
   * 1900-02-29 without this code needing to special-case it); any
   * fractional part (a time-of-day component) is floored away. Pure UTC
   * arithmetic throughout — `Date.UTC` and the UTC getters only, so no
   * timezone is ever consulted. `null` when the cell is not a finite
   * number: "unreadable" (the coordinator's decision 2). */
  dateIso: string | null;
  /** Signed integer grosze. `#Kwota` is already a signed value in złoty
   * (spec §7.3); converted once with `Math.round(value * 100)` — the only
   * floating-point arithmetic anywhere in this import, at this one
   * boundary. `null` when the cell is not a finite number: "unreadable". */
  amountMinor: number | null;
  /** `#Rachunek` is empty or whitespace-only — the owner's own hand-entered
   * cash rows (decision 3), which never join to a bank transaction. */
  isManual: boolean;
  /** Trimmed `#Kategoria`, or `null` when empty/whitespace — the same rule
   * `cellToTrimmedString` already applies below for `categoryOccurrences`. */
  category: string | null;
  /** Trimmed `#Opis operacji`, or `null` when empty/whitespace. Read only
   * for step 3.6's review file (AC55's "Opis (arkusz)" column) — no earlier
   * step needs the spreadsheet's own description text, since the join key
   * is (date, amount) only (AC22) and every joinable row already has a
   * clean merchant from the bank side. */
  descriptionRaw: string | null;
  /** Trimmed `#Rachunek`, or `null` when empty/whitespace — the same cell
   * `isManual` above is derived from, kept here as text for step 3.6's
   * review file (AC55's "Rachunek (arkusz)" column). */
  accountRaw: string | null;
}

export interface SheetCategoryRows {
  /** Every row below the header row with at least one non-empty cell,
   * whether or not its `#Kategoria` cell was empty. */
  rowsRead: number;
  /** Rows among `rowsRead` whose `#Kategoria` cell was empty or
   * whitespace-only — counted, contributing no category (decision 4). */
  emptyCategoryCount: number;
  /** One entry per row whose `#Kategoria` cell was not empty. */
  categoryOccurrences: CategoryOccurrence[];
  /** One entry per row read (same rows as `rowsRead`, in the same order),
   * regardless of whether its category was empty — steps 3.2-3.4 scope
   * themselves from these, not from `categoryOccurrences`, because a
   * manual or empty-category row must still be counted even though it
   * contributes no occurrence. */
  importRows: ImportRow[];
}

/** Excel's 1900 date system: day 0 is 1899-12-30. See `ImportRow.dateIso`. */
const EXCEL_EPOCH_UTC_MS = Date.UTC(1899, 11, 30);
const MS_PER_DAY = 86_400_000;

function excelSerialToIsoDate(serial: number): string {
  const days = Math.floor(serial);
  const date = new Date(EXCEL_EPOCH_UTC_MS + days * MS_PER_DAY);
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** `null` unless the cell is a finite JS number — a blank, textual or
 * formula-error cell is "unreadable" (decision 2), never coerced. */
function cellToFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * Reads one already-matched sheet: validates its header row against
 * `REQUIRED_HEADERS` (throwing `MissingSheetHeadersError` if any is absent),
 * then reads every row below it for its `#Kategoria` and `#Data operacji`
 * cells. `#Opis operacji`, `#Rachunek` and `#Kwota` are validated as present
 * but their values are not read here — later steps in this same spec need
 * them, not this one.
 */
export function readSheetCategoryRows(worksheet: XLSX.WorkSheet, sheetName: string): SheetCategoryRows {
  // header: 1 -> every row (including the header itself, at index 0) comes
  // back as a plain array of cell values rather than an object keyed by
  // header text; defval: null fills a genuinely empty cell rather than
  // leaving a hole in the array. raw is left at its default (true), so a
  // date cell comes back as its underlying Excel serial number, never a
  // formatted string and never a JS Date — exactly what the folding tie
  // -break in categories.ts compares directly.
  const allRows = XLSX.utils.sheet_to_json<unknown[]>(worksheet, { header: 1, defval: null });
  const headerRow = allRows[0] ?? [];
  const dataRows = allRows.slice(1);

  const headerIndex = new Map<string, number>();
  for (const header of REQUIRED_HEADERS) {
    const index = headerRow.findIndex((cell) => typeof cell === "string" && cell.trim() === header);
    if (index >= 0) headerIndex.set(header, index);
  }
  const missingHeaders = REQUIRED_HEADERS.filter((header) => !headerIndex.has(header));
  if (missingHeaders.length > 0) {
    throw new MissingSheetHeadersError(sheetName, missingHeaders);
  }

  const categoryColumnIndex = headerIndex.get("#Kategoria");
  const dateColumnIndex = headerIndex.get("#Data operacji");
  const accountColumnIndex = headerIndex.get("#Rachunek");
  const amountColumnIndex = headerIndex.get("#Kwota");
  const descriptionColumnIndex = headerIndex.get("#Opis operacji");
  if (
    categoryColumnIndex === undefined ||
    dateColumnIndex === undefined ||
    accountColumnIndex === undefined ||
    amountColumnIndex === undefined ||
    descriptionColumnIndex === undefined
  ) {
    // Unreachable: all four are in REQUIRED_HEADERS, and the check above
    // already refused if any were missing from headerIndex.
    throw new Error(`readSheetCategoryRows: "${sheetName}" resolved without every required column index`);
  }

  let rowsRead = 0;
  let emptyCategoryCount = 0;
  const categoryOccurrences: CategoryOccurrence[] = [];
  const importRows: ImportRow[] = [];

  for (const row of dataRows) {
    // A row with no non-empty cell is sheet padding (a used range wider than
    // its data), not a transaction: it is neither read nor an empty-category
    // row. Added by /cto after review — without it the report over-counts.
    if (row.every((cell) => cellToTrimmedString(cell) === null)) continue;
    rowsRead++;

    const categoryName = cellToTrimmedString(row[categoryColumnIndex]);
    const dateCell = row[dateColumnIndex];
    // categoryOccurrences keeps step 3.1's exact original rule for its own
    // date tie-break: `typeof === "number"`, not the stricter finite check
    // steps 3.2-3.4 use below — unrelated fields, deliberately left alone.
    if (categoryName === null) {
      emptyCategoryCount++;
    } else {
      categoryOccurrences.push({
        name: categoryName,
        dateSerial: typeof dateCell === "number" ? dateCell : null,
      });
    }

    const dateSerial = cellToFiniteNumber(dateCell);
    const amountZloty = cellToFiniteNumber(row[amountColumnIndex]);
    const accountRaw = cellToTrimmedString(row[accountColumnIndex]);
    importRows.push({
      dateIso: dateSerial !== null ? excelSerialToIsoDate(dateSerial) : null,
      amountMinor: amountZloty !== null ? Math.round(amountZloty * 100) : null,
      isManual: accountRaw === null,
      category: categoryName,
      descriptionRaw: cellToTrimmedString(row[descriptionColumnIndex]),
      accountRaw,
    });
  }

  return { rowsRead, emptyCategoryCount, categoryOccurrences, importRows };
}

/** `null`/`undefined` and a whitespace-only string both mean "empty"
 * (decision 4: "Rows whose `#Kategoria` is empty or whitespace-only are
 * counted and contribute no category"). Any other cell type is coerced to a
 * string before trimming — the contract says this column is text, so a
 * non-string, non-empty cell is not expected, but is not a reason to throw
 * away an otherwise-readable row either. */
function cellToTrimmedString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const text = typeof value === "string" ? value : String(value);
  const trimmed = text.trim();
  return trimmed.length > 0 ? trimmed : null;
}
