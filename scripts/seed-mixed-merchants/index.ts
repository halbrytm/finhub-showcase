#!/usr/bin/env node
/**
 * Seeding of mixed merchants and title-keyed pairs — step 3.5a of
 * .ai/specs/2026-09-16-eb-sync-and-history-import.md (AC64, AC65), from the
 * owner's decision A3 (.ai/specs/product-log.md, 2026-09-29, ninth turn):
 * a merchant is **mixed** when its already-categorised transactions carry
 * more than one category, and a transfer at a mixed counterparty is matched
 * on counterparty + title. This command marks the mixed merchants
 * (`public.merchant_settings`, `mixed_source = 'import'`) and writes one
 * title-keyed pair per (merchant key, title key) for them
 * (`public.merchant_categories.title_key`, `origin = 'import'`). It runs
 * once, after the history import (3.1-3.4, scripts/import-history/) has
 * categorised what it can; categorisation on arrival (3.5b) is separate and
 * is not built here.
 *
 * Usage:
 *   FINHUB_SEED_MIXED_MERCHANTS_DB_URL=<postgres-url> node scripts/seed-mixed-merchants/index.ts [--apply]
 *   node scripts/seed-mixed-merchants/index.ts [--apply]    (asks for the URL, without echo)
 *   npm run seed:mixed-merchants -- [--apply]
 *
 *   The database URL comes from FINHUB_SEED_MIXED_MERCHANTS_DB_URL (named after
 *   scripts/production-backup/'s FINHUB_BACKUP_DB_URL) or, when that is unset
 *   and stdin is a terminal, from a prompt that does not echo what is typed.
 *   Never from the command line: an argument is visible to every user in `ps`
 *   and lands in shell history, and against production the URL carries the
 *   database password (.ai/review/code-review-2026-10-03.md, O7). `--db-url`
 *   is refused with a message saying where the URL goes now. There is still no
 *   fallback to a generic variable such as DATABASE_URL: a command that writes
 *   household data should never run against "whichever database happens to be
 *   configured", so the variable is this command's own. The URL is never
 *   printed, logged or put into an error message; the target is printed as
 *   host:port only.
 *
 *   Dry run is the default. It reads the database inside a read-only
 *   transaction (`sql.begin('read only', ...)`), so nothing is written —
 *   Postgres enforces that, not merely this script's own care — and prints
 *   what --apply would do. --apply opens one read-write transaction and
 *   performs every write inside it; a failure part-way writes nothing.
 *
 * What it decides (the pure part is plan.ts):
 *   - Mixed = a non-null `merchant_key` whose transactions with a non-null
 *     `category_id` carry more than one distinct `category_id`.
 *   - For each: insert a `merchant_settings` row (`is_mixed = true`,
 *     `mixed_source = 'import'`), or flip an existing one that is not mixed.
 *     Never a row a human set (`mixed_source = 'user'` or `always_ask =
 *     true`), and an already-mixed row keeps its `mixed_source`.
 *   - For transactions at a mixed merchant whose `merchant_source` is
 *     `counterparty`, that have a title key (`deriveTitleKey` from `_shared`,
 *     the one definition 3.5b will use too) and a category: one pair per
 *     (merchant key, title key), holding the category of that key's most
 *     recent transaction (`transaction_date_resolved`, then `booking_date`,
 *     then `id`), `origin = 'import'`. Never overwrites an `origin = 'user'`
 *     pair. Plain pairs (`title_key` null) are never read or written.
 *
 *   Safe to run more than once. The second run finds every merchant already
 *   mixed and every pair already current, and writes nothing. Every write
 *   statement repeats its own guard (`on conflict do nothing`; `where
 *   is_mixed = false and always_ask = false`; `where origin = 'import'`), so
 *   a person's edit landing between this command's read and its write is
 *   never overwritten — and the report counts the rows the statements
 *   actually affected, not the rows the plan intended.
 *
 * The report is counts, in Polish, and nothing else: never an amount, a
 * description, a merchant name, a key or an id.
 *
 * I/O only: reads and writes Postgres (the `postgres` package, as
 * scripts/import-history/index.ts does) and prints the report. Every decision
 * is plan.ts's.
 */
import postgres from "postgres";

import {
  planSeeding,
  type ExistingSetting,
  type ExistingTitlePair,
  type SeedPlan,
  type SeedTransaction,
} from "./plan.ts";

class SeedFailure extends Error {}

function fail(message: string): never {
  throw new SeedFailure(message);
}

/** Where the database URL comes from. Never the command line (O7). */
export const DB_URL_ENV = "FINHUB_SEED_MIXED_MERCHANTS_DB_URL";

const USAGE = `Użycie: ${DB_URL_ENV}=<adres-postgres> node scripts/seed-mixed-merchants/index.ts [--apply]`;

const DB_URL_FLAG_REFUSED =
  `Opcja --db-url nie jest już obsługiwana: adres w wierszu poleceń widać w \`ps\` i w historii powłoki. ` +
  `Podaj adres bazy w zmiennej środowiskowej ${DB_URL_ENV} albo uruchom polecenie bez niej w terminalu ` +
  `i wpisz adres, gdy o niego zapyta (nie będzie widoczny).\n${USAGE}`;

// ---------------------------------------------------------------------------
// CLI arguments
// ---------------------------------------------------------------------------

export interface Args {
  apply: boolean;
}

export function parseArgs(argv: readonly string[]): Args {
  let apply = false;

  for (const arg of argv) {
    // Refused before anything else, and the value is never repeated back.
    if (arg === "--db-url" || arg.startsWith("--db-url=")) {
      fail(DB_URL_FLAG_REFUSED);
    } else if (arg === "--apply") {
      apply = true;
    } else {
      fail(`Nieznany argument.\n${USAGE}`);
    }
  }

  return { apply };
}

/** Printed, never the password or the full URL. */
export function describeDbTarget(dbUrl: string): string {
  let url: URL;
  try {
    url = new URL(dbUrl);
  } catch {
    // Never the URL itself, nor the parser's message, which can quote it.
    fail("Adres bazy nie jest poprawnym adresem.");
  }
  const port = url.port.length > 0 ? url.port : "5432";
  return `${url.hostname}:${port}`;
}

// ---------------------------------------------------------------------------
// The database URL — environment, else a prompt without echo
// ---------------------------------------------------------------------------

/**
 * Reads one line from a terminal without echoing it. The prompt goes to
 * stderr, so stdout carries only the report. Ctrl-C and Ctrl-D abort.
 */
function promptWithoutEcho(prompt: string): Promise<string> {
  const stdin = process.stdin;
  return new Promise((resolve, reject) => {
    let value = "";
    const finish = (error: SeedFailure | null): void => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.removeListener("data", onData);
      process.stderr.write("\n");
      if (error) {
        reject(error);
      } else {
        resolve(value);
      }
    };
    const onData = (chunk: Buffer): void => {
      for (const char of chunk.toString("utf8")) {
        if (char === "\r" || char === "\n") {
          finish(null);
          return;
        }
        if (char === "\u0003" || char === "\u0004") {
          finish(new SeedFailure("Przerwano. Nic nie zapisano."));
          return;
        }
        if (char === "\u007f" || char === "\b") {
          value = value.slice(0, -1);
        } else {
          value += char;
        }
      }
    };
    process.stderr.write(prompt);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on("data", onData);
  });
}

async function resolveDbUrl(): Promise<string> {
  const fromEnv = process.env[DB_URL_ENV];
  if (fromEnv !== undefined && fromEnv.length > 0) {
    return fromEnv;
  }
  if (!process.stdin.isTTY) {
    fail(`Brak adresu bazy: ustaw zmienną środowiskową ${DB_URL_ENV}.\n${USAGE}`);
  }
  const typed = (await promptWithoutEcho("Adres bazy (postgres://…, nie będzie widoczny): ")).trim();
  if (typed.length === 0) {
    fail("Nie podano adresu bazy. Nic nie zapisano.");
  }
  return typed;
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

async function loadTransactions(tx: postgres.TransactionSql): Promise<SeedTransaction[]> {
  // Only a transaction with both a merchant key and a category can make a
  // merchant mixed or seed a pair, so no other row is read. Bank rows only
  // (`origin = 'bank'`, job 1 §6.1): a cash entry is not bank evidence of
  // anything about a merchant, and its `booking_date` is null. The dates are cast
  // to text: `YYYY-MM-DD` compares correctly as a string, and no driver
  // timezone conversion can move one.
  const rows = await tx<
    {
      id: string;
      merchant_key: string;
      merchant_source: "counterparty" | "description" | null;
      description_raw: string | null;
      category_id: string;
      transaction_date_resolved: string;
      booking_date: string;
    }[]
  >`
    select id, merchant_key, merchant_source, description_raw, category_id,
           transaction_date_resolved::text as transaction_date_resolved,
           booking_date::text as booking_date
    from public.transactions
    where origin = 'bank' and merchant_key is not null and status = 'BOOK' and category_id is not null
  `;
  return rows.map((row) => ({
    id: row.id,
    merchantKey: row.merchant_key,
    merchantSource: row.merchant_source,
    descriptionRaw: row.description_raw,
    categoryId: row.category_id,
    transactionDateResolved: row.transaction_date_resolved,
    bookingDate: row.booking_date,
  }));
}

async function loadSettings(tx: postgres.TransactionSql): Promise<ExistingSetting[]> {
  const rows = await tx<
    {
      merchant_key: string;
      is_mixed: boolean;
      mixed_source: "import" | "automatic" | "user" | null;
      always_ask: boolean;
    }[]
  >`
    select merchant_key, is_mixed, mixed_source, always_ask from public.merchant_settings
  `;
  return rows.map((row) => ({
    merchantKey: row.merchant_key,
    isMixed: row.is_mixed,
    mixedSource: row.mixed_source,
    alwaysAsk: row.always_ask,
  }));
}

/** Title-keyed pairs only. A plain pair (`title_key` null) is the ordinary
 * merchant-level pair this command never reads. */
async function loadTitlePairs(tx: postgres.TransactionSql): Promise<ExistingTitlePair[]> {
  const rows = await tx<
    { merchant_key: string; title_key: string; category_id: string; origin: "import" | "user" }[]
  >`
    select merchant_key, title_key, category_id, origin
    from public.merchant_categories
    where title_key is not null
  `;
  return rows.map((row) => ({
    merchantKey: row.merchant_key,
    titleKey: row.title_key,
    categoryId: row.category_id,
    origin: row.origin,
  }));
}

// ---------------------------------------------------------------------------
// Writing (--apply only) — the rows each statement actually affected
// ---------------------------------------------------------------------------

interface WriteCounts {
  settingsInserted: number;
  settingsFlipped: number;
  titlePairsInserted: number;
  titlePairsUpdated: number;
}

async function writePlan(tx: postgres.TransactionSql, plan: SeedPlan): Promise<WriteCounts> {
  const counts: WriteCounts = { settingsInserted: 0, settingsFlipped: 0, titlePairsInserted: 0, titlePairsUpdated: 0 };

  for (const merchantKey of plan.settingInserts) {
    // `on conflict do nothing`: a row that appeared since the read — a
    // person's — is never overwritten.
    const result = await tx`
      insert into public.merchant_settings (merchant_key, is_mixed, mixed_source, updated_by, updated_at)
      values (${merchantKey}, true, 'import', null, now())
      on conflict (merchant_key) do nothing
    `;
    counts.settingsInserted += result.count;
  }

  for (const merchantKey of plan.settingUpdates) {
    // The guard is the whole rule, repeated: only a row that is not mixed, that
    // nobody asked to "always ask" about, and that no member said "no" to
    // (`mixed_source = 'user'` with `is_mixed = false`, job 4 AC13).
    const result = await tx`
      update public.merchant_settings
      set is_mixed = true, mixed_source = 'import', updated_by = null, updated_at = now()
      where merchant_key = ${merchantKey} and is_mixed = false and always_ask = false
        and mixed_source is null
    `;
    counts.settingsFlipped += result.count;
  }

  for (const pair of plan.titlePairInserts) {
    const result = await tx`
      insert into public.merchant_categories (merchant_key, title_key, category_id, origin, updated_by, updated_at)
      values (${pair.merchantKey}, ${pair.titleKey}, ${pair.categoryId}, 'import', null, now())
      on conflict (merchant_key, title_key) do nothing
    `;
    counts.titlePairsInserted += result.count;
  }

  for (const pair of plan.titlePairUpdates) {
    // "and origin = 'import'": a person's pair is never rewritten.
    const result = await tx`
      update public.merchant_categories
      set category_id = ${pair.categoryId}, updated_by = null, updated_at = now()
      where merchant_key = ${pair.merchantKey} and title_key = ${pair.titleKey} and origin = 'import'
    `;
    counts.titlePairsUpdated += result.count;
  }

  return counts;
}

interface SeedResult {
  plan: SeedPlan;
  /** `null` on a dry run. */
  written: WriteCounts | null;
}

async function runInTransaction(tx: postgres.TransactionSql, apply: boolean): Promise<SeedResult> {
  const transactions = await loadTransactions(tx);
  const settings = await loadSettings(tx);
  const titlePairs = await loadTitlePairs(tx);
  const plan = planSeeding(transactions, settings, titlePairs);
  const written = apply ? await writePlan(tx, plan) : null;
  return { plan, written };
}

async function run(dbUrl: string, args: Args): Promise<SeedResult> {
  const sql = postgres(dbUrl, { max: 1 });
  try {
    if (args.apply) {
      return await sql.begin((tx) => runInTransaction(tx, true));
    }
    // Read only: enforced by Postgres itself, not merely by this script's own
    // care.
    return await sql.begin("read only", (tx) => runInTransaction(tx, false));
  } finally {
    await sql.end({ timeout: 5 });
  }
}

// ---------------------------------------------------------------------------
// Report — counts only, in Polish
// ---------------------------------------------------------------------------

function printReport({ plan, written }: SeedResult): void {
  if (written) {
    console.log(`Sprzedawcy oznaczeni jako mieszani: ${written.settingsInserted + written.settingsFlipped}`);
    console.log(`Sprzedawcy już mieszani (bez zmian): ${plan.settingsAlreadyMixed}`);
    console.log(`Sprzedawcy ustawieni ręcznie (bez zmian): ${plan.settingsHumanSet}`);
    console.log(`Pary tytułowe wstawione: ${written.titlePairsInserted}`);
    console.log(`Pary tytułowe zaktualizowane: ${written.titlePairsUpdated}`);
    console.log(`Pary tytułowe już aktualne (bez zmian): ${plan.titlePairsAlreadyCurrent}`);
    console.log(`Pary tytułowe ustawione ręcznie (bez zmian): ${plan.titlePairsUserOwned}`);
    console.log("Tryb: zapis — zmiany zapisane.");
  } else {
    console.log(
      `Sprzedawcy, którzy zostaliby oznaczeni jako mieszani: ${plan.settingInserts.length + plan.settingUpdates.length}`,
    );
    console.log(`Sprzedawcy już mieszani (bez zmian): ${plan.settingsAlreadyMixed}`);
    console.log(`Sprzedawcy ustawieni ręcznie (bez zmian): ${plan.settingsHumanSet}`);
    console.log(`Pary tytułowe, które zostałyby wstawione: ${plan.titlePairInserts.length}`);
    console.log(`Pary tytułowe, które zostałyby zaktualizowane: ${plan.titlePairUpdates.length}`);
    console.log(`Pary tytułowe już aktualne (bez zmian): ${plan.titlePairsAlreadyCurrent}`);
    console.log(`Pary tytułowe ustawione ręcznie (bez zmian): ${plan.titlePairsUserOwned}`);
    console.log("Tryb: próba — nic nie zapisano.");
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const dbUrl = await resolveDbUrl();
  console.log(`Baza docelowa: ${describeDbTarget(dbUrl)}`);
  printReport(await run(dbUrl, args));
}

main().catch((error) => {
  if (error instanceof SeedFailure) {
    console.error(error.message);
  } else {
    // Never the error itself: a database error's message or detail can quote
    // a key, and this command prints no key.
    const code =
      typeof error === "object" && error !== null && "code" in error && typeof error.code === "string"
        ? `, kod ${error.code}`
        : "";
    console.error(`Nieoczekiwany błąd (${error instanceof Error ? error.name : "nieznany"}${code}). Nic nie zapisano.`);
  }
  process.exitCode = 1;
});
