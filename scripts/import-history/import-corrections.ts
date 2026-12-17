#!/usr/bin/env node
/**
 * Applying the owner's corrections from a reviewed side-by-side workbook —
 * step 3.6 of .ai/specs/2026-09-16-eb-sync-and-history-import.md (AC57).
 *
 * This is the "index-style entry file" the coordinator's brief asks for
 * (decision 4's parenthetical: "or an index-style entry file of your
 * choosing under the same directory — state which"), named
 * `import-corrections.ts` rather than `corrections.ts` itself, to keep the
 * same split every other file in this directory already uses: pure
 * parsing/validation lives in a module with no I/O of its own
 * (corrections.ts, mirroring workbook.ts/join.ts/pairs.ts/apply.ts/
 * review.ts), and I/O — reading the file, opening Postgres, printing the
 * report — lives in a thin entry file (this one, mirroring index.ts).
 * `package.json`'s `import:corrections` script points at this file.
 *
 * Usage:
 *   node scripts/import-history/import-corrections.ts --file <review.xlsx> --db-url <postgres-url> [--apply]
 *
 *   --file and --db-url are both required, no default, no environment
 *   fallback — the same reasoning index.ts's own header comment already
 *   gives for the main import: a script that writes the owner's real
 *   category data should never silently fall back to "whichever database
 *   happens to be configured".
 *
 *   Reads only the file's first sheet (the review workbook has exactly one
 *   — AC55) and, on it, only the two columns named exactly "ID transakcji"
 *   and "Korekta kategorii" on row 1 (AC57) — every other column (status,
 *   dates, amounts, descriptions, the category the import already
 *   assigned) is never read.
 *
 *   Dry run by default; --apply writes. Both open one transaction
 *   (`sql.begin('read only', ...)` / `sql.begin(...)`, matching index.ts's
 *   own convention) so a refusal found only after loading the database's
 *   own transaction/category rows still guarantees nothing is written, even
 *   under --apply — corrections.ts's `validateCorrectionRows` collects
 *   every offending row before this file ever queues a write, and finding
 *   even one throws `CorrectionsRefusalError` before any `update` runs.
 *
 *   Every row with a non-empty correction whose transaction id and category
 *   both resolve gets `category_id` set to that category and
 *   `category_source = 'manual'`, unconditionally overwriting whatever the
 *   transaction held (AC57's own words) — this script never checks whether
 *   the new value differs from the old one.
 *
 *   Prints Polish, matching scripts/pending-probe/index.ts's own choice for
 *   a script the owner reads output from directly (AGENTS.md: "anything a
 *   user reads: Polish") — counts and row numbers only, plus category names
 *   where the coordinator's decision 4 explicitly allows them ("category
 *   names allowed"); never a transaction id, amount, description or date.
 *
 * Never reads or opens the owner's real spreadsheet or review file — this
 * script is generic over any file matching AC57's two-column contract, and
 * is exercised only against invented fixtures.
 */
import { readFileSync } from "node:fs";

import postgres from "postgres";
import * as XLSX from "xlsx";

import { categoryFoldKey } from "./categories.ts";
import {
  locateCorrectionHeaders,
  readCorrectionRows,
  validateCorrectionRows,
  MissingCorrectionHeadersError,
  type RefusalRow,
  type ValidatedCorrection,
} from "./corrections.ts";

class CorrectionsFailure extends Error {}

function fail(message: string): never {
  throw new CorrectionsFailure(message);
}

/** Thrown from inside the transaction when any row is refused — causes the
 * transaction to roll back (defensive: no `update` was ever queued for any
 * row once even a single refusal exists, but this guarantees it rather than
 * relying on that alone) and is caught in `main()` to print the report. */
class CorrectionsRefusalError extends Error {
  readonly refusals: readonly RefusalRow[];
  readonly rowsRead: number;
  readonly correctionsFound: number;

  constructor(refusals: readonly RefusalRow[], rowsRead: number, correctionsFound: number) {
    super("corrections refused");
    this.refusals = refusals;
    this.rowsRead = rowsRead;
    this.correctionsFound = correctionsFound;
  }
}

const USAGE =
  "Usage: node scripts/import-history/import-corrections.ts --file <review.xlsx> --db-url <postgres-url> [--apply]";

// ---------------------------------------------------------------------------
// CLI arguments
// ---------------------------------------------------------------------------

export interface Args {
  file: string;
  dbUrl: string;
  apply: boolean;
}

export function parseArgs(argv: readonly string[]): Args {
  let file: string | undefined;
  let dbUrl: string | undefined;
  let apply = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--file") {
      file = argv[++i];
    } else if (arg?.startsWith("--file=")) {
      file = arg.slice("--file=".length);
    } else if (arg === "--db-url") {
      dbUrl = argv[++i];
    } else if (arg?.startsWith("--db-url=")) {
      dbUrl = arg.slice("--db-url=".length);
    } else if (arg === "--apply") {
      apply = true;
    } else {
      fail(`Nieznany argument: "${arg}".\n${USAGE}`);
    }
  }

  if (!file || !dbUrl) {
    fail(USAGE);
  }

  return { file, dbUrl, apply };
}

function describeDbTarget(dbUrl: string): string {
  let url: URL;
  try {
    url = new URL(dbUrl);
  } catch {
    fail("--db-url nie jest poprawnym adresem URL.");
  }
  const port = url.port.length > 0 ? url.port : "5432";
  return `${url.hostname}:${port}`;
}

// ---------------------------------------------------------------------------
// Reading the file (I/O — the only place this script touches node:fs).
// AC57: only the first sheet, and on it only the two required columns.
// ---------------------------------------------------------------------------

function readSheetRows(filePath: string): { headerRow: unknown[]; dataRows: unknown[][] } {
  let buffer: Buffer;
  try {
    buffer = readFileSync(filePath);
  } catch (error) {
    fail(`Nie można odczytać pliku "${filePath}": ${error instanceof Error ? error.message : String(error)}`);
  }

  const workbook = XLSX.read(buffer, { type: "buffer" });
  const sheetName = workbook.SheetNames[0];
  if (!sheetName) {
    fail(`Plik "${filePath}" nie zawiera żadnego arkusza.`);
  }
  const worksheet = workbook.Sheets[sheetName];
  if (!worksheet) {
    fail(`Nie można odczytać arkusza "${sheetName}" z pliku "${filePath}".`); // unreachable
  }

  const allRows = XLSX.utils.sheet_to_json<unknown[]>(worksheet, { header: 1, defval: null });
  const headerRow = allRows[0] ?? [];
  const dataRows = allRows.slice(1);
  return { headerRow, dataRows };
}

// ---------------------------------------------------------------------------
// Database phase — one transaction, matching index.ts's own convention.
// ---------------------------------------------------------------------------

interface DatabasePhaseResult {
  refusals: RefusalRow[];
  corrections: ValidatedCorrection[];
}

async function runPhaseInTransaction(
  tx: postgres.TransactionSql,
  rows: ReturnType<typeof readCorrectionRows>,
  apply: boolean,
): Promise<DatabasePhaseResult> {
  // Bank rows only (`origin = 'bank'`, job 1 §6.1): a correction file is made
  // from the import's review file, which holds bank rows alone, so a cash
  // row's id in one is a mistake and is refused as an unknown transaction.
  const transactionRows = await tx<{ id: string; category_id: string | null }[]>`
    select id, category_id from public.transactions where origin = 'bank' and status = 'BOOK'
  `;
  const knownTransactionCategoryIds = new Map(transactionRows.map((row) => [row.id, row.category_id] as const));

  const categoryRows = await tx<{ id: string; name: string }[]>`select id, name from public.categories`;
  const categoryIdByFoldKey = new Map(categoryRows.map((row) => [categoryFoldKey(row.name), row.id] as const));

  const { refusals, corrections } = validateCorrectionRows(rows, knownTransactionCategoryIds, categoryIdByFoldKey);

  if (refusals.length > 0) {
    // Nothing is queued below; throwing here also rolls back the
    // transaction defensively, guaranteeing "change nothing" even under
    // --apply, rather than relying solely on this function's own control
    // flow never reaching the write loop.
    throw new CorrectionsRefusalError(refusals, rows.length, rows.filter((row) => row.correctionText !== null).length);
  }

  if (apply) {
    for (const correction of corrections) {
      await tx`
        update public.transactions
        set category_id = ${correction.categoryId}, category_source = 'manual'
        where id = ${correction.transactionId}
      `;
    }
  }

  return { refusals, corrections };
}

async function runDatabasePhase(
  args: Args,
  rows: ReturnType<typeof readCorrectionRows>,
): Promise<DatabasePhaseResult> {
  const sql = postgres(args.dbUrl, { max: 1 });
  try {
    if (args.apply) {
      return await sql.begin((tx) => runPhaseInTransaction(tx, rows, true));
    }
    return await sql.begin("read only", (tx) => runPhaseInTransaction(tx, rows, false));
  } finally {
    await sql.end({ timeout: 5 });
  }
}

// ---------------------------------------------------------------------------
// Report — counts and row numbers only; category names allowed (decision
// 4); never a transaction id, amount, description or date.
// ---------------------------------------------------------------------------

const REFUSAL_MESSAGES: Record<RefusalRow["reason"], (row: RefusalRow) => string> = {
  missing_transaction_id: (row) => `Wiersz ${row.sheetRowNumber}: korekta bez identyfikatora transakcji.`,
  invalid_transaction_id: (row) => `Wiersz ${row.sheetRowNumber}: identyfikator transakcji ma nieprawidłowy format.`,
  unknown_transaction_id: (row) => `Wiersz ${row.sheetRowNumber}: nieznany identyfikator transakcji.`,
  unknown_category: (row) => `Wiersz ${row.sheetRowNumber}: nieznana kategoria "${row.categoryText}".`,
};

function printRefusals(error: CorrectionsRefusalError): void {
  console.log(`Wiersze odczytane: ${error.rowsRead}`);
  console.log(`Znalezione korekty: ${error.correctionsFound}`);
  console.log(`Zastosowane korekty: 0`);
  console.log(`Odmowa: ${error.refusals.length} błędnych wierszy — nic nie zapisano.`);
  for (const refusal of error.refusals) {
    console.log(REFUSAL_MESSAGES[refusal.reason](refusal));
  }
}

function printSuccess(params: {
  rowsRead: number;
  correctionsFound: number;
  corrections: readonly ValidatedCorrection[];
  apply: boolean;
}): void {
  const { rowsRead, correctionsFound, corrections, apply } = params;
  console.log(`Wiersze odczytane: ${rowsRead}`);
  console.log(`Znalezione korekty: ${correctionsFound}`);
  if (apply) {
    console.log(`Zastosowane korekty: ${corrections.length}`);
  } else {
    const changingExisting = corrections.filter((c) => c.hadExistingCategory).length;
    const fillingEmpty = corrections.length - changingExisting;
    console.log(`Korekty, które zostałyby zastosowane: ${corrections.length}`);
    console.log(`  z tego zmieniających istniejącą kategorię: ${changingExisting}`);
    console.log(`  z tego wypełniających puste: ${fillingEmpty}`);
  }
  console.log(apply ? "Tryb: zastosowano — zmiany zapisane." : "Tryb: podgląd — nic nie zapisano.");
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  console.log(`Cel bazy danych: ${describeDbTarget(args.dbUrl)}`);

  const { headerRow, dataRows } = readSheetRows(args.file);

  let indexes: ReturnType<typeof locateCorrectionHeaders>;
  try {
    indexes = locateCorrectionHeaders(headerRow);
  } catch (error) {
    if (error instanceof MissingCorrectionHeadersError) {
      fail(`Brak wymaganej kolumny (kolumn): ${error.missingHeaders.join(", ")}.`);
    }
    throw error;
  }

  const rows = readCorrectionRows(dataRows, indexes);
  const correctionsFound = rows.filter((row) => row.correctionText !== null).length;

  try {
    const phase = await runDatabasePhase(args, rows);
    printSuccess({ rowsRead: rows.length, correctionsFound, corrections: phase.corrections, apply: args.apply });
  } catch (error) {
    if (error instanceof CorrectionsRefusalError) {
      printRefusals(error);
      process.exitCode = 1;
      return;
    }
    throw error;
  }
}

main().catch((error) => {
  if (error instanceof CorrectionsFailure) {
    console.error(error.message);
  } else {
    console.error("Nieoczekiwany błąd:", error);
  }
  process.exitCode = 1;
});
