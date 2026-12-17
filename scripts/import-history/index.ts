#!/usr/bin/env node
/**
 * History import — steps 3.1-3.4 and 3.6 of
 * .ai/specs/2026-09-16-eb-sync-and-history-import.md: create the full
 * category list from every year of the owner's spreadsheet (3.1), join its
 * 2026+ rows onto already-synced transactions (3.2), write the
 * merchant->category pairs those joins imply (3.3), apply both to the
 * transactions already in the database (3.4), and — with `--review` — write
 * a side-by-side review workbook for the owner to check by eye (3.6). One
 * command, one report. Categorisation on arrival (3.5) is a separate step
 * and is not built here.
 *
 * Local, one-off, never deployed (spec §7.3, §11 phase 3).
 *
 * Usage:
 *   node scripts/import-history/index.ts --file <path.xlsx> --db-url <postgres-url> [--apply] [--review <path.xlsx>]
 *
 *   --file and --db-url are both required, with no default and no
 *   environment-variable fallback for either — unlike
 *   scripts/bootstrap-connection/index.ts's FINHUB_DATABASE_URL, by this
 *   step's own design: a script that writes the owner's real category and
 *   transaction data should never silently fall back to "whichever
 *   database happens to be configured".
 *
 *   Dry run is the default. It still opens the database — steps 3.2-3.4
 *   need the transactions already stored there to join against, and step
 *   3.3 needs to know which merchant keys already carry a human's own pair
 *   — but does so inside a read-only transaction (`sql.begin('read only',
 *   ...)`), so nothing is ever written; Postgres enforces that, not just
 *   this script's own care. A dry run never *writes* `public.categories`:
 *   step 3.1's category list exists only in memory for the length of one
 *   run, and every fold key downstream is matched against that in-memory
 *   list rather than a database id — the coordinator's decision 1. It does
 *   read `public.categories` now, in both modes, for step 3.6's review file
 *   ("categoryNamesById" below) — a read, never a write, and unrelated to
 *   the fold-key matching decision 1 protects. --apply opens a single
 *   read-write transaction and performs every write (3.1 through 3.4)
 *   inside it.
 *
 *   --apply is safe to run more than once (spec §8's edge-case table: "the
 *   import is run twice"). Categories are upserted by fold key (step 3.1's
 *   original rule, unchanged); merchant->category pairs are upserted by
 *   merchant key, never touching a pair a human wrote (`origin = 'user'`)
 *   and always rewriting one this import wrote before (`origin =
 *   'import'`); and a transaction is only ever categorised while its
 *   `category_id` is still null, so a second run never re-touches what the
 *   first one, or a human since, already set.
 *
 *   --review <path> (AC55, AC56, step 3.6) writes one .xlsx workbook to
 *   that path — dry run or apply — holding one row per kept spreadsheet row
 *   and one row per stored transaction joined to no row, side by side, so
 *   the owner can check every 2026 match by eye before trusting it. Checked
 *   *before* the spreadsheet is even read (`assertReviewPathAllowed`
 *   below): refused if its parent directory resolves inside this
 *   repository, or if the file already exists (never overwritten). Written
 *   only after the database phase has succeeded — under --apply, after
 *   commit — so a failed run leaves no file at all. All row-building logic
 *   lives in review.ts; this file only decides the path, converts the
 *   result to bytes and writes them, mode 0600.
 *
 * Never reads or opens the owner's real spreadsheet (docs/Rachunki.xlsx) —
 * this script is generic over any file matching the §7.3 contract, and is
 * exercised only against invented fixtures.
 *
 * I/O only: reads the file (node:fs), parses it (XLSX.read — never
 * XLSX.readFile, whose ESM build needs XLSX.set_fs first), talks to
 * Postgres (the `postgres` package, as scripts/bootstrap-connection/index.ts
 * already does) and prints the report. Every computation lives in
 * workbook.ts, categories.ts, join.ts, pairs.ts, apply.ts and review.ts, and
 * is called from here. The import's own stdout stays counts and category
 * names only (unchanged by step 3.6) — the review file is the only place
 * row data goes.
 */
import { chmodSync, existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import postgres from "postgres";
import * as XLSX from "xlsx";

import {
  type ApplyCandidateTransaction,
  type ApplyPlanResult,
  type JoinedForApply,
  type PairForApply,
  planCategoryApplication,
} from "./apply.ts";
import {
  categoryFoldKey,
  foldCategoryNames,
  markOwnTransfers,
  MissingOwnTransferCategoryError,
  NO_CATEGORY_FOLD_KEY,
  type CategoryOccurrence,
  type FoldedCategory,
} from "./categories.ts";
import {
  classifyImportRows,
  joinRowsToTransactions,
  type ClassifyImportRowsResult,
  type JoinCandidateRow,
  type JoinResult,
} from "./join.ts";
import {
  computeMerchantCategoryPairs,
  planMerchantCategoryUpserts,
  type ComputePairsResult,
  type ExistingMerchantCategoryRow,
  type MerchantCategoryUpsertPlanItem,
  type PlanMerchantCategoryUpsertsResult,
} from "./pairs.ts";
import {
  buildReviewRows,
  buildReviewWorkbook,
  type StoredTransactionForReview,
} from "./review.ts";
import { matchingSheets, MissingSheetHeadersError, readSheetCategoryRows, type ImportRow } from "./workbook.ts";

class ImportFailure extends Error {}

function fail(message: string): never {
  throw new ImportFailure(message);
}

const USAGE =
  "Usage: node scripts/import-history/index.ts --file <path.xlsx> --db-url <postgres-url> [--apply] [--review <path.xlsx>]";

// ---------------------------------------------------------------------------
// CLI arguments
// ---------------------------------------------------------------------------

export interface Args {
  file: string;
  dbUrl: string;
  apply: boolean;
  /** AC55/AC56, step 3.6. `null` when `--review` was not given — nothing is
   * written. */
  review: string | null;
}

export function parseArgs(argv: readonly string[]): Args {
  let file: string | undefined;
  let dbUrl: string | undefined;
  let apply = false;
  let review: string | undefined;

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
    } else if (arg === "--review") {
      review = argv[++i];
    } else if (arg?.startsWith("--review=")) {
      review = arg.slice("--review=".length);
    } else {
      fail(`Unknown argument: "${arg}".\n${USAGE}`);
    }
  }

  if (!file || !dbUrl) {
    fail(USAGE);
  }

  return { file, dbUrl, apply, review: review ?? null };
}

// ---------------------------------------------------------------------------
// --review path (AC55, AC56, step 3.6): checked before the spreadsheet is
// even read. Follows scripts/pending-probe/index.ts's own repository-
// boundary check (`assertProbeDirOutsideRepo`) but simpler: the coordinator's
// decision 1 asks for the *parent directory* to be resolved with
// `realpathSync` directly, not climbed to the nearest existing ancestor —
// the review file's directory is expected to already exist, unlike
// pending-probe's own output directory, which it creates itself.
// ---------------------------------------------------------------------------

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

export function assertReviewPathAllowed(reviewPath: string): void {
  const parentDir = dirname(resolve(reviewPath));
  let parentReal: string;
  try {
    parentReal = realpathSync(parentDir);
  } catch (error) {
    fail(
      `Cannot resolve the directory holding --review "${reviewPath}": ` +
        `${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const repoRootReal = realpathSync(REPO_ROOT);
  const rel = relative(repoRootReal, parentReal);
  const isInsideRepo = rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
  if (isInsideRepo) {
    fail(`--review path resolves inside the repository (${repoRootReal}) — refusing.`);
  }
  if (existsSync(reviewPath)) {
    fail(`--review path already exists: "${reviewPath}" — refusing to overwrite.`);
  }
}

// ---------------------------------------------------------------------------
// Database target — printed, never the password or the full URL
// ---------------------------------------------------------------------------

export function describeDbTarget(dbUrl: string): string {
  let url: URL;
  try {
    url = new URL(dbUrl);
  } catch {
    fail(`--db-url is not a valid URL.`);
  }
  const port = url.port.length > 0 ? url.port : "5432";
  return `${url.hostname}:${port}`;
}

// ---------------------------------------------------------------------------
// Reading the workbook (I/O: the file path is only ever touched here)
// ---------------------------------------------------------------------------

interface ReadResult {
  sheetsRead: number[];
  rowsRead: number;
  emptyCategoryCount: number;
  occurrences: CategoryOccurrence[];
  importRows: ImportRow[];
}

function readWorkbook(filePath: string): ReadResult {
  let buffer: Buffer;
  try {
    buffer = readFileSync(filePath);
  } catch (error) {
    fail(`Cannot read file "${filePath}": ${error instanceof Error ? error.message : String(error)}`);
  }

  const workbook = XLSX.read(buffer, { type: "buffer" });
  const sheets = matchingSheets(workbook.SheetNames);

  const sheetsRead: number[] = [];
  let rowsRead = 0;
  let emptyCategoryCount = 0;
  const occurrences: CategoryOccurrence[] = [];
  const importRows: ImportRow[] = [];

  for (const sheet of sheets) {
    const worksheet = workbook.Sheets[sheet.name];
    if (!worksheet) continue; // unreachable: sheet.name came from workbook.SheetNames
    // MissingSheetHeadersError propagates out of readWorkbook and is caught
    // by main(), which prints it and exits non-zero without writing
    // anything (decision 4).
    const sheetRows = readSheetCategoryRows(worksheet, sheet.name);
    sheetsRead.push(sheet.year);
    rowsRead += sheetRows.rowsRead;
    emptyCategoryCount += sheetRows.emptyCategoryCount;
    occurrences.push(...sheetRows.categoryOccurrences);
    importRows.push(...sheetRows.importRows);
  }

  return { sheetsRead, rowsRead, emptyCategoryCount, occurrences, importRows };
}

// ---------------------------------------------------------------------------
// Step 3.1's write, now a participant in the single transaction the
// coordinator's decision 1 asks for rather than the owner of its own.
// ---------------------------------------------------------------------------

export interface CategoryWriteSummary {
  /** Folded categories with no matching existing row — inserted fresh. */
  inserted: number;
  /** Folded categories whose fold key already existed — left untouched. */
  alreadyPresent: number;
}

async function writeCategories(
  tx: postgres.TransactionSql,
  categories: readonly FoldedCategory[],
): Promise<CategoryWriteSummary> {
  const existingRows = await tx<{ name: string }[]>`select name from public.categories`;

  // Group existing rows by fold key so a hand-made collision (two rows that
  // already fold to the same key) is caught before anything is inserted,
  // rather than silently picking one of them to keep.
  const namesByFoldKey = new Map<string, string[]>();
  for (const row of existingRows) {
    const foldKey = categoryFoldKey(row.name);
    const names = namesByFoldKey.get(foldKey);
    if (names) {
      names.push(row.name);
    } else {
      namesByFoldKey.set(foldKey, [row.name]);
    }
  }
  const colliding = [...namesByFoldKey.values()].filter((names) => names.length > 1).flat().sort();
  if (colliding.length > 0) {
    fail(
      `Refusing to write: public.categories already has more than one row folding to the same ` +
        `name: ${colliding.join(", ")}.`,
    );
  }

  // A folded category whose fold key already exists is left exactly as it
  // is (no rename, no change to active or is_own_transfer — the owner may
  // have edited either in the app); every other one is a fresh insert.
  const toInsert = categories.filter((category) => !namesByFoldKey.has(categoryFoldKey(category.name)));
  for (const category of toInsert) {
    await tx`
      insert into public.categories (name, active, is_own_transfer)
      values (${category.name}, true, ${category.isOwnTransfer})
    `;
  }

  return { inserted: toInsert.length, alreadyPresent: categories.length - toInsert.length };
}

// ---------------------------------------------------------------------------
// Loading what steps 3.2-3.4 need (I/O). Money and dates are cast to text
// in SQL and parsed back explicitly here — `bigint` columns come back as
// strings from `postgres` by default, and a `date` column as a JS `Date`
// unless cast, which this script never wants: every date the import
// touches is an ISO string, start to finish, matching the rest of the
// codebase's own convention (e.g. tests/sync/balances.test.ts).
// ---------------------------------------------------------------------------

// StoredTransactionForReview (review.ts) is a strict superset of join.ts's
// own StoredTransactionForJoin — the two extra columns (description_raw,
// merchant_display) exist only for step 3.6's review file, but are cheap to
// select every run and let joinRowsToTransactions/apply's own mapping below
// accept this richer row unchanged.
//
// Bank rows only (`origin = 'bank'`, job 1 §6.1): a cash entry has no bank
// description and is not in the spreadsheet's bank join; reading it would put
// it into the join, the apply pass and the review file.
async function loadStoredTransactions(tx: postgres.TransactionSql): Promise<StoredTransactionForReview[]> {
  const rows = await tx<
    {
      id: string;
      transaction_date_resolved: string;
      amount_minor: string;
      direction: "DBIT" | "CRDT";
      merchant_key: string | null;
      merchant_display: string | null;
      description_raw: string | null;
      category_id: string | null;
    }[]
  >`
    select id, transaction_date_resolved::text, amount_minor::text, direction, merchant_key,
           merchant_display, description_raw, category_id
    from public.transactions
    where origin = 'bank' and status = 'BOOK'
    order by transaction_date_resolved, id
  `;
  return rows.map((row) => ({
    id: row.id,
    transactionDateResolved: row.transaction_date_resolved,
    amountMinor: Number(row.amount_minor),
    direction: row.direction,
    merchantKey: row.merchant_key,
    merchantDisplay: row.merchant_display,
    descriptionRaw: row.description_raw,
    categoryId: row.category_id,
  }));
}

/** Step 3.6's review file (AC55): `categories.id` -> name, for a transaction
 * that already carried a category before this run — that id may not be one
 * of this run's own fold keys at all (a category from a previous import run,
 * or set by a human), so it can only be resolved against the database.
 * Read in both modes: a dry run never writes `public.categories`, but
 * reading it here is unrelated to the fold-key matching the coordinator's
 * decision 1 protects. */
async function loadCategoryNamesById(tx: postgres.TransactionSql): Promise<Map<string, string>> {
  const rows = await tx<{ id: string; name: string }[]>`select id, name from public.categories`;
  return new Map(rows.map((row) => [row.id, row.name] as const));
}

async function loadExistingMerchantCategories(tx: postgres.TransactionSql): Promise<ExistingMerchantCategoryRow[]> {
  // Plain, merchant-level pairs only (`title_key is null`). A title-keyed pair
  // (step 3.5a, AC65) shares its merchant key with the plain one, and this
  // import neither reads nor writes one — see `writeMerchantCategoryUpserts`.
  const rows = await tx<{ merchant_key: string; origin: "import" | "user" }[]>`
    select merchant_key, origin from public.merchant_categories where title_key is null
  `;
  return rows.map((row) => ({ merchantKey: row.merchant_key, origin: row.origin }));
}

/** Apply mode only: `categories.id` for every fold key, built after step
 * 3.1's own write in the same transaction so a freshly inserted category is
 * visible here too. */
async function loadCategoryFoldKeyToId(tx: postgres.TransactionSql): Promise<Map<string, string>> {
  const rows = await tx<{ id: string; name: string }[]>`select id, name from public.categories`;
  const map = new Map<string, string>();
  for (const row of rows) map.set(categoryFoldKey(row.name), row.id);
  return map;
}

function resolveCategoryId(foldKeyToId: ReadonlyMap<string, string>, foldKey: string): string {
  const id = foldKeyToId.get(foldKey);
  if (!id) {
    // Unreachable under --apply: every fold key reaching this point came
    // from a category occurrence in the same workbook read that produced
    // the folded list just written, or already present, in this same
    // transaction.
    throw new Error(`No category found for fold key "${foldKey}".`);
  }
  return id;
}

async function writeMerchantCategoryUpserts(
  tx: postgres.TransactionSql,
  items: readonly MerchantCategoryUpsertPlanItem[],
  foldKeyToId: ReadonlyMap<string, string>,
): Promise<void> {
  for (const item of items) {
    const categoryId = resolveCategoryId(foldKeyToId, item.categoryFoldKey);
    if (item.action === "insert") {
      await tx`
        insert into public.merchant_categories (merchant_key, category_id, origin, updated_by, updated_at)
        values (${item.merchantKey}, ${categoryId}, 'import', null, now())
      `;
    } else {
      // "and origin = 'import'" is a defensive second guard, not the
      // primary one — planMerchantCategoryUpserts (pairs.ts) already
      // excludes any 'user' row from this list entirely. "and title_key is
      // null" (step 3.5a, AC65) is not defensive: a merchant key may now also
      // hold title-keyed pairs, and rewriting those to the merchant-level
      // category would undo the seeding.
      await tx`
        update public.merchant_categories
        set category_id = ${categoryId}, updated_by = null, updated_at = now()
        where merchant_key = ${item.merchantKey} and title_key is null and origin = 'import'
      `;
    }
  }
}

async function writeTransactionCategorisation(
  tx: postgres.TransactionSql,
  items: readonly { transactionId: string; categoryFoldKey: string }[],
  foldKeyToId: ReadonlyMap<string, string>,
): Promise<void> {
  for (const item of items) {
    const categoryId = resolveCategoryId(foldKeyToId, item.categoryFoldKey);
    // "and category_id is null" is a defensive second guard — apply.ts's
    // own plan already only ever includes a transaction that was
    // null-category among the snapshot it was given.
    await tx`
      update public.transactions
      set category_id = ${categoryId}, category_source = 'import'
      where id = ${item.transactionId} and category_id is null
    `;
  }
}

// ---------------------------------------------------------------------------
// Orchestration: 3.1 -> 3.2 -> 3.3 -> 3.4, inside one transaction — a single
// `sql.begin(...)` under --apply, `sql.begin('read only', ...)` otherwise
// (the coordinator's decision 1).
// ---------------------------------------------------------------------------

interface DatabasePhaseResult {
  /** `null` in dry run: step 3.1's categories are never written to the
   * database there. Everything downstream matches by fold key against the
   * in-memory folded list instead. */
  categoryWriteSummary: CategoryWriteSummary | null;
  joinResult: JoinResult;
  pairsResult: ComputePairsResult;
  upsertPlan: PlanMerchantCategoryUpsertsResult;
  applyPlan: ApplyPlanResult;
  /** Step 3.6's review file needs every stored transaction, not only the
   * joined ones — a transaction joined to no row still gets its own row
   * (AC55). */
  storedTransactions: StoredTransactionForReview[];
  /** Step 3.6's review file (AC55): `categories.id` -> name, for a
   * transaction whose category predates this run. */
  categoryNamesById: Map<string, string>;
  /** The owner's decision, 2026-09-24: joined rows labelled "Bez
   * kategorii" — left uncategorised by their own row, on purpose. */
  joinedWithNoCategoryLabelCount: number;
}

async function runPhaseInTransaction(
  tx: postgres.TransactionSql,
  categories: readonly FoldedCategory[],
  candidates: readonly JoinCandidateRow[],
  apply: boolean,
): Promise<DatabasePhaseResult> {
  const categoryWriteSummary = apply ? await writeCategories(tx, categories) : null;

  // Step 3.2: load every stored transaction and join the joinable rows.
  const storedTransactions = await loadStoredTransactions(tx);
  const joinResult = joinRowsToTransactions(candidates, storedTransactions);

  // The owner's decision, 2026-09-24: a joined row labelled "Bez kategorii"
  // ("I could not work out what this was") contributes no merchant pair
  // (step 3.3) and gives its own transaction no own-row category (step
  // 3.4) — it never reaches either computation below, so it cannot be
  // counted toward a merchant's frequency/tie-break, and its transaction
  // stays null-category, eligible for pass 2 like any other empty one.
  // AC22/AC37 are unaffected: the row already consumed its join key above.
  const joinedWithNoCategoryLabelCount = joinResult.joined.filter(
    (joined) => joined.row.categoryFoldKey === NO_CATEGORY_FOLD_KEY,
  ).length;
  const joinedWithUsableCategory = joinResult.joined.filter(
    (joined) => joined.row.categoryFoldKey !== NO_CATEGORY_FOLD_KEY,
  );

  // Step 3.3: the merchant -> category pairs the joined rows imply, and
  // their outcome against whatever `public.merchant_categories` already
  // holds.
  const pairsResult = computeMerchantCategoryPairs(
    joinedWithUsableCategory.map((joined) => ({
      merchantKey: joined.transaction.merchantKey,
      categoryFoldKey: joined.row.categoryFoldKey,
      transactionDateResolved: joined.transaction.transactionDateResolved,
    })),
  );
  const existingMerchantCategories = await loadExistingMerchantCategories(tx);
  const upsertPlan = planMerchantCategoryUpserts(pairsResult.pairs, existingMerchantCategories);

  let foldKeyToId: Map<string, string> | null = null;
  if (apply) {
    foldKeyToId = await loadCategoryFoldKeyToId(tx);
    await writeMerchantCategoryUpserts(tx, upsertPlan.items, foldKeyToId);
  }

  // Step 3.4: apply to the transactions themselves — every stored
  // transaction is a candidate for pass 2, not only the joined ones.
  const applyCandidates: ApplyCandidateTransaction[] = storedTransactions.map((transaction) => ({
    id: transaction.id,
    merchantKey: transaction.merchantKey,
    categoryId: transaction.categoryId,
  }));
  const joinedForApply: JoinedForApply[] = joinedWithUsableCategory.map((joined) => ({
    transactionId: joined.transaction.id,
    categoryFoldKey: joined.row.categoryFoldKey,
  }));
  // Only insert/update items count as "import-origin" after this run — a
  // key left alone because it is user-owned must never feed pass 2.
  const pairsForApply: PairForApply[] = upsertPlan.items.map((item) => ({
    merchantKey: item.merchantKey,
    categoryFoldKey: item.categoryFoldKey,
  }));
  const applyPlan = planCategoryApplication(applyCandidates, joinedForApply, pairsForApply);

  if (apply && foldKeyToId) {
    await writeTransactionCategorisation(tx, applyPlan.items, foldKeyToId);
  }

  // Step 3.6 (AC55): read regardless of --review — index.ts's caller
  // decides whether to use it, and the cost is one small select over
  // `public.categories`, positioned after any write above so a freshly
  // inserted category (--apply) is already visible here too.
  const categoryNamesById = await loadCategoryNamesById(tx);

  return {
    categoryWriteSummary,
    joinResult,
    pairsResult,
    upsertPlan,
    applyPlan,
    storedTransactions,
    categoryNamesById,
    joinedWithNoCategoryLabelCount,
  };
}

async function runDatabasePhase(
  args: Args,
  categories: readonly FoldedCategory[],
  candidates: readonly JoinCandidateRow[],
): Promise<DatabasePhaseResult> {
  const sql = postgres(args.dbUrl, { max: 1 });
  try {
    if (args.apply) {
      return await sql.begin((tx) => runPhaseInTransaction(tx, categories, candidates, true));
    }
    // Read only: steps 3.2-3.4 need the stored transactions and the
    // existing merchant pairs to compute their counts, but a dry run
    // writes nothing — enforced by Postgres itself, not merely by this
    // script's own care (decision 1).
    return await sql.begin("read only", (tx) => runPhaseInTransaction(tx, categories, candidates, false));
  } finally {
    await sql.end({ timeout: 5 });
  }
}

// ---------------------------------------------------------------------------
// Report (decision 7) — counts only, never an amount, description,
// account value or date.
// ---------------------------------------------------------------------------

function printReport(params: {
  sheetsRead: readonly number[];
  rowsRead: number;
  emptyCategoryCount: number;
  categories: readonly FoldedCategory[];
  foldedAwayCount: number;
  classification: ClassifyImportRowsResult;
  phase: DatabasePhaseResult;
  apply: boolean;
}): void {
  const { sheetsRead, rowsRead, emptyCategoryCount, categories, foldedAwayCount, classification, phase, apply } =
    params;
  const { joinResult, pairsResult, upsertPlan, applyPlan, categoryWriteSummary, joinedWithNoCategoryLabelCount } = phase;

  console.log(`Sheets read: ${sheetsRead.length > 0 ? sheetsRead.join(", ") : "(none)"}`);
  console.log(`Rows read: ${rowsRead}`);
  console.log(`Rows with an empty category: ${emptyCategoryCount}`);
  console.log(`Distinct categories after folding: ${categories.length}`);
  console.log(`Spellings folded away: ${foldedAwayCount}`);
  console.log("Categories:");
  for (const category of categories) {
    console.log(`  - ${category.name}${category.isOwnTransfer ? " (own transfer)" : ""}`);
  }
  if (categoryWriteSummary) {
    console.log(`Categories inserted: ${categoryWriteSummary.inserted}`);
    console.log(`Categories already present (left unchanged): ${categoryWriteSummary.alreadyPresent}`);
  }

  console.log(`Rows with an unreadable date (not kept, not joined): ${classification.undatedCount}`);
  console.log(`Rows kept (dated 2026-01-01 or later): ${classification.keptCount}`);
  console.log(`Of kept, manual entries with no linked account: ${classification.manualCount}`);
  console.log(`Of kept, empty category: ${classification.emptyCategoryCount}`);
  console.log(`Of kept, unreadable amount: ${classification.unreadableCount}`);
  console.log(`Of kept, joinable: ${classification.candidates.length}`);

  console.log(`Joined to a stored transaction: ${joinResult.joined.length}`);
  console.log(`Did not match any stored transaction: ${joinResult.unmatchedRowCount}`);
  console.log(`Ambiguous rows, left unjoined: ${joinResult.ambiguousRowCount}`);
  console.log(
    `Ambiguous keys whose candidate transactions share one merchant: ${joinResult.ambiguousKeysSharingOneMerchantCount}`,
  );
  console.log(`Joined rows whose transaction has no merchant key: ${pairsResult.joinedWithoutMerchantCount}`);
  console.log(
    `Joined rows labelled 'Bez kategorii' (left uncategorised by their own row): ${joinedWithNoCategoryLabelCount}`,
  );

  if (apply) {
    console.log(`Merchant-category pairs inserted: ${upsertPlan.insertedCount}`);
    console.log(`Merchant-category pairs updated: ${upsertPlan.updatedCount}`);
    console.log(`Merchant-category pairs left unchanged (user-owned): ${upsertPlan.leftUserOwnedCount}`);
    console.log(`Transactions categorised from their own row: ${applyPlan.ownRowCount}`);
    console.log(`Transactions categorised from a merchant pair: ${applyPlan.merchantPairCount}`);
    console.log(`Stored transactions still uncategorised: ${applyPlan.stillUncategorisedCount}`);
  } else {
    console.log(`Merchant-category pairs that would be inserted: ${upsertPlan.insertedCount}`);
    console.log(`Merchant-category pairs that would be updated: ${upsertPlan.updatedCount}`);
    console.log(`Merchant-category pairs that would be left unchanged (user-owned): ${upsertPlan.leftUserOwnedCount}`);
    console.log(`Transactions that would be categorised from their own row: ${applyPlan.ownRowCount}`);
    console.log(`Transactions that would be categorised from a merchant pair: ${applyPlan.merchantPairCount}`);
    console.log(`Stored transactions that would remain uncategorised: ${applyPlan.stillUncategorisedCount}`);
  }

  console.log(apply ? "Mode: applied — categories, pairs and transactions written." : "Mode: dry run — nothing written.");
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));

  // AC55/AC56 (step 3.6): checked before anything else touches the
  // spreadsheet or the database.
  if (args.review !== null) {
    assertReviewPathAllowed(args.review);
  }

  // Printed before anything else, and never the password or the full URL —
  // even in dry-run mode, which now also connects (decision 1).
  console.log(`Database target: ${describeDbTarget(args.dbUrl)}`);

  let readResult: ReadResult;
  try {
    readResult = readWorkbook(args.file);
  } catch (error) {
    if (error instanceof MissingSheetHeadersError) {
      fail(error.message);
    }
    throw error;
  }
  const { sheetsRead, rowsRead, emptyCategoryCount, occurrences, importRows } = readResult;

  const foldResult = foldCategoryNames(occurrences);

  let categories: FoldedCategory[];
  try {
    categories = markOwnTransfers(foldResult.categories);
  } catch (error) {
    if (error instanceof MissingOwnTransferCategoryError) {
      fail(error.message);
    }
    throw error;
  }

  const classification = classifyImportRows(importRows);

  const phase = await runDatabasePhase(args, categories, classification.candidates);

  // AC55 (step 3.6): only after the database phase above has succeeded —
  // under --apply, `runDatabasePhase` only returns once its transaction has
  // committed, so a failed run never reaches this point and writes no file.
  if (args.review !== null) {
    const categoryNamesByFoldKey = new Map(categories.map((category) => [categoryFoldKey(category.name), category.name] as const));
    const reviewRows = buildReviewRows({
      classifiedRows: classification.classifiedRows,
      joinResult: phase.joinResult,
      storedTransactions: phase.storedTransactions,
      applyPlan: phase.applyPlan,
      categoryNamesByFoldKey,
      categoryNamesById: phase.categoryNamesById,
    });
    const workbook = buildReviewWorkbook(reviewRows);
    const buffer = XLSX.write(workbook, { bookType: "xlsx", type: "buffer" }) as Buffer;
    writeFileSync(args.review, buffer, { mode: 0o600 });
    chmodSync(args.review, 0o600); // explicit, in case umask affected the mode above
    console.log(`Review file written: ${args.review}`);
  }

  printReport({
    sheetsRead,
    rowsRead,
    emptyCategoryCount,
    categories,
    foldedAwayCount: foldResult.foldedAwayCount,
    classification,
    phase,
    apply: args.apply,
  });
}

main().catch((error) => {
  if (error instanceof ImportFailure) {
    console.error(error.message);
  } else {
    console.error("Unexpected error:", error);
  }
  process.exitCode = 1;
});
