#!/usr/bin/env node
/**
 * B6 (#131): owner-run, one-off import of the draft 2026 budget, spec
 * .ai/specs/2026-10-19-budget-2027.md §7 steps 1–7 and the implementation brief.
 *
 * Usage: node scripts/budget-import-2026/index.ts --file <path.tsv|path.md> [--apply]
 * Database URL: FINHUB_BUDGET_IMPORT_DB_URL only; no default or fallback.
 * The connection must run as postgres. Never deployed; only the owner runs production.
 * A 2026 plan already present refuses the entire import; this is not a merge command.
 *
 * Order (Iskra spec .ai/specs/2026-10-25-iskra-sync.md §4.2): link Iskra → its first sync and pairing →
 * categorise Iskra's instalment and insurance rows → only then this import, so January–October
 * lines are computed with Iskra's rows. Every run (dry run and --apply) first reports, in its own
 * read-only transaction before anything is written, how many booked 2026 rows of accounts whose
 * connection's institution is Iskra's (`ISKRA_INSTITUTION`) have no category, by the „bez kategorii”
 * rule (`isUncategorised`), or that no Iskra connection exists (AC10). Above 0, the run says the
 * import should wait. --apply then continues only after an explicit „tak” on stdin when Iskra is
 * missing or that count is above 0; anything else, end of input included, writes nothing.
 *
 * TSV / Markdown pipe table: nr data kategoria kto opis komentarz zl tag nazwa.
 * Markdown: the header row immediately before the |---| separator; lines outside the table are
 * ignored. Outer pipes are decided once, from the header row: if it starts with `|`, every table
 * line must start and end with `|` and one of each is stripped; if not, no line may start with `|`
 * and a trailing `|` separates an empty last cell (e.g. an empty nazwa). A row that disagrees
 * with the header is refused with its line number.
 * zl: whole złoty, digits only; a single leading minus marks a REFUND row (`-1200`), which matches
 * one counted CRDT piece (PLN, booked, not excluded, not paired, not own-transfer, no amount floor)
 * on the same date and category with round(grosze / 100) = |zl|. A positive zl matches DBIT only.
 * Refund J flags the credit piece; refund P pins it to the item of its folded nazwa and adds a
 * budget_item_refunds row (the piece's month, its exact grosze), only when that nazwa has at
 * least one applied DBIT P row (else reported, skipped); refund Z is counted, nothing done.
 * Refused before any database work, naming the line: a different header, a row disagreeing with
 * the Markdown header's outer pipes, a wrong column count, a date that is not YYYY-MM-DD, a zl that
 * is not an optional minus plus digits or is "-0", a tag outside P/J/Z.
 * Parsing and matching live in plan.ts. Merchant, description and comment are discarded.
 * Output contains only counts (refund J / refund P separately), line numbers, controlled reasons
 * and the year. Missing seed names come solely from sides.ts's fixed §4.3 list, never from input
 * or stored data.
 * Errors from the filesystem, driver and shared computations are never printed verbatim.
 *
 * Dry run is the default: sql.begin('read only', ...) enforces no writes in Postgres.
 * Plan, sides, marks and amounts are projected in memory. --apply writes all seven steps
 * in one transaction (postgres, max: 1), with finhub.source = import, without pair_hold.
 * Any error, including a deferred constraint failure, rolls back all writes and log rows.
 * Read categories AFTER inserting the plan (B1 header REQUIREMENTS ON B4b).
 * Insert category lines and Drobne memberships together in category_id order.
 * No approval, 2027 plan, migrations, bank calls, credential-file reads or report files.
 *
 * OCTOBER ONLY (spec §7, amended 2026-10-28; briefs .ai/review/budget-b6-october.impl.md and
 * budget-b6-october.round2-impl.md):
 *   node scripts/budget-import-2026/index.ts --october-only                       (the dry run)
 *   node scripts/budget-import-2026/index.ts --october-only --apply <fingerprint> (writes that plan)
 * Owner-run on or after 2026-11-01, after the import above ran on 2026-10-26 with a partial October.
 * Same database URL variable, same postgres-role check, same finhub.source = import, no --file and
 * no Iskra check (nothing is imported again). The clock is Europe/Warsaw's date of `new Date()`, or of
 * FINHUB_BUDGET_IMPORT_NOW when set (an ISO-8601 instant with an explicit zone, for tests; any other
 * value is refused, and the report says when it was used). The rules are pure, in
 * supabase/functions/_shared/budget/october.ts:
 *   - refuses before 2026-11-01 in Warsaw (before connecting), with no 2026 plan, or on a plan that
 *     is not a draft;
 *   - every line's October = its base net in October (baseNetsOfYear over the stored sides, pins and
 *     flags, the computation step 4 uses); Drobne's = Σ its members' October base net; hand-edited
 *     October cells included and reported apart; the written October carries edited = false, as an
 *     imported amount does; a stored line of a poza planem category is left as stored and counted;
 *   - on a refunded line every refund that is not hand-edited follows (refundRows, AC17–AC19), and
 *     the 2027 refunded line's months 1..n that are not hand-edited follow 2026's new amounts
 *     (nextYearRefundRows) — what src/lib/budget/edit.ts performSaveLineMonths computes for
 *     budget_save_line. That RPC refuses a caller who is not a household member (42501), so this
 *     postgres-run script writes the same computed months itself.
 * Dry run (default): sql.begin('read only', ...), prints the hand-edited October cells apart and
 * FIRST, then per line the stored October → the new one, every refund month that follows (2026 and
 * 2027) old → new, the per-side October totals, by category name and amount, and last the
 * fingerprint: the first 16 hex digits of sha-256 over october.ts `octoberWritePlan` — every cell
 * the run would write, with the stored month it was computed from and its new values, in a stable
 * order. The dry run is the basis: --apply requires that fingerprint (refused before connecting
 * when missing or not 16 hex digits), recomputes everything inside its transaction after its locks,
 * and refuses with nothing written when the fingerprint differs („Plan zmienił się od podglądu”) —
 * so a member's edit between the dry run and apply is never silently taken as the new basis.
 * MONEY BOUND: the script runs as postgres, so I12 (check_budget_plan_total) does not fire. Before
 * writing, october.ts `octoberMoneyRefusal` checks the plans the cells change (2026, and 2027 when a
 * 2027 refund follows), read whole with their items and the previous year's items, with the cells
 * applied: I12's total by exactSum within Number.MAX_SAFE_INTEGER grosze and planGrid not throwing,
 * else the run refuses with nothing written (the dry run too). After the write, apply takes I12's
 * own advisory lock ('budget_plan_total:' || plan id) per checked plan in year order and repeats the
 * check over what is then stored, so a member's concurrent raise is counted by one side or the
 * other. --apply: one read-write transaction;
 * locks in the budget's global order (20261024140000 LOCK ORDER: the 2026 plan row FOR NO KEY UPDATE
 * against a concurrent approval, then the 2025 lines FOR SHARE, the 2026 side rows, the 2026 lines,
 * the 2027 lines FOR NO KEY UPDATE), then ONE statement writes: an UPDATE of budget_line_months
 * setting amount_minor, edited and refund_minor of exactly the cells october.ts returns, each only
 * where the stored month still equals what was read (else the whole run rolls back; this
 * stored-row guard stays beside the fingerprint, for an edit after apply's own read). Nothing else
 * is written: no item, payment, item refund, pin, flag, side, Drobne membership, line row or
 * refund_edited flag.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { extname } from "node:path";
import { createInterface } from "node:readline";
import postgres from "postgres";
import { ISKRA_INSTITUTION } from "../../src/lib/transakcje/accounts.ts";
import { monthLabel, warsawDate } from "../../supabase/functions/_shared/calendar.ts";
import { formatMagnitude, MINUS_SIGN } from "../../supabase/functions/_shared/money.ts";
import {
  octoberBoundYears, octoberClosed, octoberMoneyRefusal, octoberOnly, octoberOnlyRefusal, octoberWritePlan,
  type OctoberBoundPlan, type OctoberCell, type OctoberLine, type OctoberLineResult, type OctoberMoneyRefusal,
  type OctoberNextLine, type OctoberRefusal, type OctoberResult,
} from "../../supabase/functions/_shared/budget/october.ts";
import { seedSides } from "../../supabase/functions/_shared/budget/sides.ts";
import { compareNames } from "../../supabase/functions/_shared/text/names.ts";
import type {
  CountedSide, Flag, ItemKind, LineRefund, PieceInput, Pin, PlanItem, PlanLineMonth, Side,
} from "../../supabase/functions/_shared/budget/types.ts";
import { isUncategorised, type ListRow, type SplitPart } from "../../supabase/functions/_shared/transactions/filter.ts";
import {
  ImportRefusal, isRefund, matchRows, parseImport, planLines, projectedMarks, YEAR,
  type Category, type ImportRow, type Lines, type Matches,
} from "./plan.ts";

const USAGE = "Użycie: node scripts/budget-import-2026/index.ts --file <plik.tsv|plik.md> [--apply]. "
  + "Kolejność (§4.2): połącz Iskra → pierwsza synchronizacja i parowanie → skategoryzuj ratę i ubezpieczenie na Iskra "
  + "→ dopiero wtedy ten import. "
  + "Październik po jego zamknięciu (od 1 listopada): najpierw podgląd "
  + "node scripts/budget-import-2026/index.ts --october-only — niczego nie zapisuje i podaje odcisk planu zapisu; "
  + "potem zapis tego samego planu: node scripts/budget-import-2026/index.ts --october-only --apply <odcisk>.";

type Args =
  | { mode: "import"; file: string; extension: ".tsv" | ".md"; dbUrl: string; apply: boolean }
  | { mode: "october"; dbUrl: string; apply: boolean; fingerprint: string | null; now: Date; clockFromEnv: boolean };

function readDbUrl(): string {
  const dbUrl = process.env.FINHUB_BUDGET_IMPORT_DB_URL;
  if (!dbUrl?.trim()) throw new ImportRefusal("Brak FINHUB_BUDGET_IMPORT_DB_URL. Import nie rozpoczął się.");
  return dbUrl;
}

/** The October mode's clock: now, or FINHUB_BUDGET_IMPORT_NOW (tests) — an instant with a zone. */
function readClock(): { now: Date; clockFromEnv: boolean } {
  const value = process.env.FINHUB_BUDGET_IMPORT_NOW;
  if (value === undefined) return { now: new Date(), clockFromEnv: false };
  const instant = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;
  const now = new Date(value);
  if (!instant.test(value) || !Number.isFinite(now.getTime())) {
    throw new ImportRefusal("FINHUB_BUDGET_IMPORT_NOW musi być chwilą ISO-8601 ze strefą (np. 2026-11-01T08:00:00+01:00). Import nie rozpoczął się.");
  }
  return { now, clockFromEnv: true };
}

function parseArgs(argv: readonly string[]): Args {
  let file: string | undefined;
  let apply = false;
  // --apply's value, the dry run's fingerprint (October mode only; header, OCTOBER ONLY).
  let fingerprint: string | null = null;
  let october = false;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--file" && file === undefined && argv[i + 1]?.trim() && !argv[i + 1]!.startsWith("--")) {
      file = argv[++i]!;
    } else if (argv[i] === "--apply" && !apply) {
      apply = true;
      if (argv[i + 1] !== undefined && !argv[i + 1]!.startsWith("--")) fingerprint = argv[++i]!;
    } else if (argv[i] === "--october-only" && !october) {
      october = true;
    } else {
      throw new ImportRefusal(`Nieprawidłowe argumenty. ${USAGE}`);
    }
  }
  if (october) {
    if (file !== undefined) {
      throw new ImportRefusal(`--october-only nie przyjmuje --file: niczego nie importuje ponownie. ${USAGE}`);
    }
    return { mode: "october", dbUrl: readDbUrl(), apply, fingerprint, ...readClock() };
  }
  // The import's --apply takes no value.
  if (fingerprint !== null) throw new ImportRefusal(`Nieprawidłowe argumenty. ${USAGE}`);
  if (!file) throw new ImportRefusal(`Brak --file. ${USAGE}`);
  const extension = extname(file);
  if (extension !== ".tsv" && extension !== ".md") throw new ImportRefusal("Plik musi mieć rozszerzenie .tsv albo .md.");
  return { mode: "import", file, extension, dbUrl: readDbUrl(), apply };
}

/** Column contracts: B1 migration §1; categories color_group: 20260930180000.
 * Deliberately no active filter: retired categories also need a 2026 side. */
async function readCategories(tx: postgres.TransactionSql): Promise<Category[]> {
  const rows = await tx<{ id: string; name: string; color_group: string; is_own_transfer: boolean }[]>`
    select id, name, color_group, is_own_transfer from public.categories order by id
  `;
  return rows.map((c) => ({ id: c.id, name: c.name, colorGroup: c.color_group, isOwnTransfer: c.is_own_transfer }));
}

/** Same visible rows as src/lib/transakcje/data.ts visibleQuery/readTransactions:
 * BOOK plus pending HOLD, using resolved dates. SQL has no PostgREST 1000-row cap.
 * Splits: 20261009100000 §1; pair membership: 20261004160000. No sensitive text selected. */
async function readTransactions(tx: postgres.TransactionSql, categories: readonly Category[]): Promise<{
  rows: ListRow[]; booked: Set<string>;
}> {
  const records = await tx<{
    id: string; account_id: string | null; date: string; amount_minor: string; currency: string;
    direction: "DBIT" | "CRDT"; category_id: string | null; excluded_from_totals: boolean;
    status: "BOOK" | "HOLD"; paired: boolean; category_outside_totals: boolean;
    parts: { categoryId: string; amountMinor: string; outside: boolean }[];
  }[]>`
    select t.id, t.account_id, t.transaction_date_resolved::text as date, t.amount_minor::text,
           t.currency, t.direction, t.category_id, t.excluded_from_totals, t.status,
           exists(select 1 from public.transaction_pair_members m where m.transaction_id = t.id) as paired,
           -- #145: categories.counts_in_totals (20261025130000), read beside the row so the Category type is unchanged;
           -- each extra part's own category's too (outside), so a part counts by its own category (split.ts).
           exists(select 1 from public.categories c where c.id = t.category_id and not c.counts_in_totals) as category_outside_totals,
           coalesce((select jsonb_agg(jsonb_build_object('categoryId', p.category_id,
                     'amountMinor', p.amount_minor::text,
                     'outside', exists(select 1 from public.categories pc
                                        where pc.id = p.category_id and not pc.counts_in_totals))
                     order by p.category_id)
                       from public.transaction_split_parts p where p.transaction_id = t.id), '[]'::jsonb) as parts
      from public.transactions t
     where t.transaction_date_resolved >= '2026-01-01' and t.transaction_date_resolved < '2027-01-01'
       and (t.status = 'BOOK' or (t.status = 'HOLD' and t.hold_state = 'pending'))
     order by t.transaction_date_resolved, t.id
  `;
  const ownTransfers = new Map(categories.map((c) => [c.id, c.isOwnTransfer]));
  const amount = (raw: string): number => {
    const n = Number(raw);
    if (!Number.isSafeInteger(n) || n < 0) throw new ImportRefusal("Kwota w bazie nie jest bezpieczną, nieujemną liczbą całkowitą groszy.");
    return n;
  };
  return {
    booked: new Set(records.filter((r) => r.status === "BOOK").map((r) => r.id)),
    rows: records.map((r) => ({
      id: r.id, accountId: r.account_id, resolvedDate: r.date, amountMinor: amount(r.amount_minor),
      currency: r.currency, direction: r.direction, categoryId: r.category_id,
      categoryIsOwnTransfer: r.category_id !== null && ownTransfers.get(r.category_id) === true,
      categoryOutsideTotals: r.category_outside_totals,
      excludedFromTotals: r.excluded_from_totals, paired: r.paired,
      merchantDisplay: null, descriptionRaw: null,
      extraParts: r.parts.map((p): SplitPart => ({
        categoryId: p.categoryId, amountMinor: amount(p.amountMinor),
        ...(p.outside === true ? { categoryOutsideTotals: true } : {}),
      })),
    })),
  };
}

/** B3a §1: no copy of pinnability here. All direct INSERTs still invoke guard_budget_piece. */
async function readMarks(tx: postgres.TransactionSql): Promise<{ pins: Pin[]; flags: Flag[] }> {
  const pins = await tx<{ transaction_id: string; part: string | null; item_id: string; kind: ItemKind }[]>`
    select p.transaction_id, p.part, p.item_id, i.kind
      from public.budget_pins p join public.budget_items i on i.id = p.item_id order by p.id
  `;
  const flags = await tx<{ transaction_id: string; part: string | null }[]>`
    select transaction_id, part from public.budget_one_offs order by id
  `;
  return {
    pins: pins.map((p) => ({ transactionId: p.transaction_id, part: p.part, itemId: p.item_id, itemKind: p.kind })),
    flags: flags.map((f) => ({ transactionId: f.transaction_id, part: f.part })),
  };
}

async function writeMarks(tx: postgres.TransactionSql, planId: string, matches: Matches): Promise<void> {
  for (const { piece } of matches.flags) {
    await tx`insert into public.budget_one_offs (transaction_id, part) values (${piece.transactionId}, ${piece.part})`;
  }
  for (const item of matches.items) {
    const [created] = await tx<{ id: string }[]>`
      insert into public.budget_items (plan_id, name, kind, category_id, suggestion)
      values (${planId}, ${item.name}, 'wydatek', ${item.categoryId}, false) returning id
    `;
    for (const { row, piece } of item.rows) {
      await tx`
        insert into public.budget_item_payments (item_id, month, amount_minor)
        values (${created!.id}, ${Number(row.date.slice(5, 7))}, ${piece.row.amountMinor})
      `;
      await tx`
        insert into public.budget_pins (transaction_id, part, item_id)
        values (${piece.transactionId}, ${piece.part}, ${created!.id})
      `;
    }
    // Refund rows (round-2 brief §2): the credit piece's month and its exact grosze, after the
    // item's payments (BU007 reads the item's kind, always wydatek here), then its pin.
    for (const { piece } of item.refunds) {
      await tx`
        insert into public.budget_item_refunds (item_id, month, amount_minor)
        values (${created!.id}, ${Number(piece.row.resolvedDate.slice(5, 7))}, ${piece.row.amountMinor})
      `;
      await tx`
        insert into public.budget_pins (transaction_id, part, item_id)
        values (${piece.transactionId}, ${piece.part}, ${created!.id})
      `;
    }
  }
}

async function writeLines(tx: postgres.TransactionSql, planId: string, plan: Lines, categories: readonly Category[]): Promise<void> {
  const members = new Set(plan.drobneMembers);
  const ownLines = new Map(plan.lines.filter((l) => l.categoryId !== null).map((l) => [l.categoryId, l]));
  // One shared category order for BOTH line and membership inserts (B1's side-row locks).
  for (const category of categories) {
    if (members.has(category.id)) {
      await tx`insert into public.budget_drobne_members (plan_id, category_id) values (${planId}, ${category.id})`;
    } else {
      const line = ownLines.get(category.id);
      if (line) await writeLine(line);
    }
  }
  const drobne = plan.lines.find((l) => l.categoryId === null);
  if (drobne) await writeLine(drobne);

  async function writeLine(line: Lines["lines"][number]): Promise<void> {
    const [created] = await tx<{ id: string }[]>`
      insert into public.budget_lines (plan_id, kind, category_id)
      values (${planId}, ${line.categoryId === null ? "drobne" : "category"}, ${line.categoryId}) returning id
    `;
    for (let month = 1; month <= 12; month += 1) {
      await tx`
        insert into public.budget_line_months (line_id, month, amount_minor)
        values (${created!.id}, ${month}, ${line.amounts[month - 1]!})
      `;
    }
  }
}

async function requirePostgres(tx: postgres.TransactionSql): Promise<void> {
  const [role] = await tx<{ role: string }[]>`select current_user as role`;
  if (role!.role !== "postgres") throw new ImportRefusal("Import wymaga połączenia z rolą postgres.");
}

/** Iskra spec AC10, §4.2: Iskra's booked 2026 rows with no category, counted by the Transakcje
 * „bez kategorii” rule over the same rows the import reads; `null` when no Iskra connection exists.
 * Institution: bank_connections.institution_name (initial schema), accounts.connection_id. */
async function readIngUncategorised(tx: postgres.TransactionSql): Promise<number | null> {
  await requirePostgres(tx);
  const [connection] = await tx<{ present: boolean }[]>`
    select exists(select 1 from public.bank_connections where institution_name = ${ISKRA_INSTITUTION}) as present
  `;
  if (!connection!.present) return null;
  const accounts = await tx<{ id: string }[]>`
    select a.id from public.accounts a join public.bank_connections c on c.id = a.connection_id
     where c.institution_name = ${ISKRA_INSTITUTION}
  `;
  const iskra = new Set(accounts.map((a) => a.id));
  const transactions = await readTransactions(tx, await readCategories(tx));
  return transactions.rows.filter((r) =>
    transactions.booked.has(r.id) && r.accountId !== null && iskra.has(r.accountId) && isUncategorised(r)).length;
}

function printIngCheck(uncategorised: number | null): void {
  console.log(uncategorised === null
    ? `Iskra bez kategorii (${YEAR}): brak połączenia z Iskra; import przed połączeniem Iskra (kolejność §4.2).`
    : `Iskra bez kategorii (${YEAR}): ${uncategorised}`);
  if (uncategorised !== null && uncategorised > 0) {
    console.log("Import powinien poczekać, aż wiersze Iskra zostaną skategoryzowane (kolejność §4.2).");
  }
}

/** True only for an explicit „tak”; end of input (no terminal, closed stdin) is a no. */
async function confirmed(): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await new Promise<string | null>((resolve) => {
      rl.once("close", () => resolve(null));
      rl.question("Kontynuować mimo to? Wpisz „tak”, aby kontynuować: ", resolve);
    });
    return answer?.trim() === "tak";
  } finally {
    rl.close();
  }
}

interface Report { matches: Matches; plan: Lines; sideCount: number; missingSeedNames: string[] }

async function importInTransaction(tx: postgres.TransactionSql, rows: readonly ImportRow[], apply: boolean): Promise<Report> {
  await requirePostgres(tx);
  await tx`select set_config('finhub.source', 'import', true)`;
  const existing = await tx`select id from public.budget_plans where year = ${YEAR}`;
  if (existing.length > 0) throw new ImportRefusal("Plan 2026 już istnieje. Import jest jednorazowy; nie łączy danych z istniejącym planem.");
  let planId: string | null = null;
  if (apply) {
    try {
      const [created] = await tx<{ id: string }[]>`insert into public.budget_plans (year) values (${YEAR}) returning id`;
      planId = created!.id;
    } catch (error) {
      if ((error as { code?: string }).code === "23505") {
        throw new ImportRefusal("Plan 2026 już istnieje. Import jest jednorazowy; nie łączy danych z istniejącym planem.");
      }
      throw error;
    }
  }
  const categories = await readCategories(tx);
  const seeded = seedSides(categories);
  if (planId !== null) {
    for (const [categoryId, side] of seeded.sides) {
      await tx`insert into public.budget_category_sides (plan_id, category_id, side) values (${planId}, ${categoryId}, ${side})`;
    }
  }
  const transactions = await readTransactions(tx, categories);
  const marks = await readMarks(tx);
  const input: PieceInput = { rows: transactions.rows, ...marks, sides: seeded.sides };
  const matches = matchRows(rows, categories, input, transactions.booked);
  if (planId !== null) await writeMarks(tx, planId, matches);
  const marked = planId === null ? projectedMarks(input, matches) : { ...input, ...await readMarks(tx) };
  const plan = planLines(categories, marked);
  if (planId !== null) await writeLines(tx, planId, plan, categories);
  return { matches, plan, sideCount: seeded.sides.size, missingSeedNames: seeded.missingSeedNames };
}

function printReport(report: Report, apply: boolean): void {
  console.log(`Plan: ${YEAR}; import jednorazowy, wersja robocza.`);
  console.log(apply ? "Tryb: zapisano w jednej transakcji." : "Tryb: próba w transakcji tylko do odczytu; nic nie zapisano.");
  console.log(`Strony kategorii: ${report.sideCount}`);
  // These values originate in the fixed list in sides.ts, never a file/database name.
  for (const name of report.missingSeedNames) console.log(`Brak kategorii z listy §4.3: ${name}`);
  console.log(`Dopasowane J: ${report.matches.flags.filter((m) => !isRefund(m.row)).length}`);
  console.log(`Dopasowane P: ${report.matches.items.reduce((n, item) => n + item.rows.length, 0)}`);
  console.log(`Zwroty J: ${report.matches.flags.filter((m) => isRefund(m.row)).length}`);
  console.log(`Zwroty P: ${report.matches.items.reduce((n, item) => n + item.refunds.length, 0)}`);
  console.log(`Z (bez zmian): ${report.matches.ordinaryCount}`);
  console.log(`Pominięte: ${report.matches.skipped.length}`);
  for (const skipped of report.matches.skipped) console.log(`Wiersz ${skipped.line}: ${skipped.reason}.`);
  console.log(`${apply ? "Zapisane linie" : "Linie do zapisania"}: ${report.plan.lines.length}`);
  console.log(`Członkowie Drobnych: ${report.plan.drobneMembers.length}`);
  console.log(`Pozycje: ${report.matches.items.length}`);
}

// ---- October only (header, OCTOBER ONLY) ----

const OCTOBER_REFUSALS: Record<OctoberRefusal, string> = {
  "october-open": `Październik ${YEAR} jeszcze trwa: --october-only działa od 1 listopada ${YEAR} (czas warszawski). Nic nie zapisano.`,
  "no-plan": `Brak planu ${YEAR}. --october-only poprawia istniejący plan i go nie tworzy. Nic nie zapisano.`,
  "not-draft": `Plan ${YEAR} jest zatwierdzony. --october-only działa tylko na wersji roboczej. Nic nie zapisano.`,
};

interface StoredLine {
  lineId: string;
  kind: "category" | "drobne";
  categoryId: string | null;
  refund: LineRefund | null;
  months: PlanLineMonth[];
}

type LockFragment = postgres.PendingQuery<postgres.Row[]>;

/** Every line of the plan of `year` with its 12 months, the Drobne line first, then by category
 * (the lock order's "Drobne line before a category line", category_id order within). Columns: B1
 * (20261023100000) budget_lines, budget_line_months. `lock` is empty in a dry run (a read-only
 * transaction refuses FOR SHARE / FOR NO KEY UPDATE). */
async function readYearLines(tx: postgres.TransactionSql, year: number, lock: LockFragment): Promise<StoredLine[]> {
  const rows = await tx<{
    id: string; kind: "category" | "drobne"; category_id: string | null; refunded: boolean;
    refund_percent: number | null; refund_delay: number | null;
    months: { month: number; amountMinor: number; refundMinor: number; edited: boolean; refundEdited: boolean }[];
  }[]>`
    select l.id, l.kind, l.category_id, l.refunded, l.refund_percent, l.refund_delay,
           coalesce((select jsonb_agg(jsonb_build_object(
                       'month', m.month, 'amountMinor', m.amount_minor, 'refundMinor', m.refund_minor,
                       'edited', m.edited, 'refundEdited', m.refund_edited) order by m.month)
                       from public.budget_line_months m where m.line_id = l.id), '[]'::jsonb) as months
      from public.budget_lines l join public.budget_plans p on p.id = l.plan_id
     where p.year = ${year}
     order by l.kind = 'category', l.category_id
     ${lock}
  `;
  return rows.map((row) => {
    if (row.months.length !== 12 || row.months.some((m, i) => m.month !== i + 1
      || !Number.isSafeInteger(m.amountMinor) || !Number.isSafeInteger(m.refundMinor))) {
      throw new ImportRefusal("Linia planu nie ma dwunastu miesięcy z kwotami w groszach. Nic nie zapisano.");
    }
    return {
      lineId: row.id, kind: row.kind, categoryId: row.category_id,
      refund: row.refunded ? { percent: row.refund_percent!, delay: row.refund_delay! } : null,
      months: row.months.map((m) => ({
        amountMinor: m.amountMinor, refundMinor: m.refundMinor, edited: m.edited, refundEdited: m.refundEdited,
      })),
    };
  });
}

/** Every item of the plan of `year` with its payments and refunds, suggestions included (I12
 * counts them all); none when that year has no plan. Columns: B1 budget_items, budget_item_payments,
 * budget_item_refunds; year_offset: 20261027130000 §1 (the same columns src/lib/budget/data.ts
 * readItems reads). */
async function readPlanItems(tx: postgres.TransactionSql, year: number): Promise<PlanItem[]> {
  const rows = await tx<{
    id: string; kind: ItemKind; category_id: string; suggestion: boolean;
    payments: { month: number; amountMinor: number }[];
    refunds: { month: number; amountMinor: number; yearOffset: number }[];
  }[]>`
    select i.id, i.kind, i.category_id, i.suggestion,
           coalesce((select jsonb_agg(jsonb_build_object('month', pay.month, 'amountMinor', pay.amount_minor)
                       order by pay.id)
                       from public.budget_item_payments pay where pay.item_id = i.id), '[]'::jsonb) as payments,
           coalesce((select jsonb_agg(jsonb_build_object('month', r.month, 'amountMinor', r.amount_minor,
                       'yearOffset', r.year_offset) order by r.id)
                       from public.budget_item_refunds r where r.item_id = i.id), '[]'::jsonb) as refunds
      from public.budget_items i join public.budget_plans p on p.id = i.plan_id
     where p.year = ${year}
     order by i.id
  `;
  const safe = (n: number): number => {
    if (!Number.isSafeInteger(n)) throw new ImportRefusal("Kwota pozycji w bazie nie jest liczbą całkowitą groszy. Nic nie zapisano.");
    return n;
  };
  return rows.map((row) => ({
    id: row.id, kind: row.kind, categoryId: row.category_id, suggestion: row.suggestion,
    payments: row.payments.map((p) => ({ month: p.month, amountMinor: safe(p.amountMinor) })),
    refunds: row.refunds.map((r) => ({ month: r.month, amountMinor: safe(r.amountMinor), yearOffset: r.yearOffset as 0 | 1 })),
  }));
}

/** The whole stored plan of `year` as the money bound reads it (october.ts `OctoberBoundPlan`):
 * sides, lines with ids and months, Drobne members, items, the previous year's items and every
 * category. Read fresh, without locks (the caller holds what it needs). */
async function readBoundPlan(tx: postgres.TransactionSql, year: number): Promise<OctoberBoundPlan> {
  const [plan] = await tx<{ id: string }[]>`select id from public.budget_plans where year = ${year}`;
  if (plan === undefined) throw new ImportRefusal(`Brak planu ${year} do sprawdzenia sumy. Nic nie zapisano.`);
  const sides = await tx<{ category_id: string; side: Side }[]>`
    select category_id, side from public.budget_category_sides where plan_id = ${plan.id} order by category_id
  `;
  const lines = await readYearLines(tx, year, tx``);
  const members = await tx<{ category_id: string }[]>`
    select category_id from public.budget_drobne_members where plan_id = ${plan.id} order by category_id
  `;
  const categories = await tx<{ id: string; active: boolean }[]>`select id, active from public.categories order by id`;
  return {
    year,
    sides: new Map(sides.map((s) => [s.category_id, s.side])),
    lines: lines.map((l) => ({ lineId: l.lineId, kind: l.kind, categoryId: l.categoryId, months: l.months })),
    drobneMembers: members.map((m) => m.category_id),
    items: await readPlanItems(tx, year),
    previousPlanItems: await readPlanItems(tx, year - 1),
    categories: categories.map((c) => ({ id: c.id, active: c.active })),
  };
}

/** The short fingerprint of exactly what a run writes: sha-256 of october.ts `octoberWritePlan`,
 * its first 16 hex digits. Printed by the dry run; --apply must name it. */
function fingerprintOf(cells: readonly OctoberCell[]): string {
  return createHash("sha256").update(octoberWritePlan(cells)).digest("hex").slice(0, 16);
}

const FINGERPRINT = /^[0-9a-f]{16}$/;

function moneyRefusalText(refusal: OctoberMoneyRefusal): string {
  return refusal.reason === "total"
    ? `Po tej zmianie suma kwot planu ${refusal.year} przekroczyłaby ${Number.MAX_SAFE_INTEGER} groszy `
      + "i ekrany budżetu nie mogłyby jej policzyć. Nic nie zapisano."
    : `Po tej zmianie ekran planu ${refusal.year} nie mógłby policzyć swoich sum. Nic nie zapisano.`;
}

/** The single write of the mode: exactly october.ts's cells, each only where the stored month is
 * still the one read. Any other count rolls the whole transaction back. The rows go as one jsonb
 * array through the driver's `json` parameter (as tests bind `budget_save_line`'s payload): a
 * `JSON.stringify` string would reach Postgres as a JSON string, which jsonb_to_recordset refuses
 * (22023; round-1 verdict, finding 1). */
async function writeOctober(tx: postgres.TransactionSql, cells: readonly OctoberCell[]): Promise<void> {
  if (cells.length === 0) return;
  const rows = cells.map((c) => ({
    line_id: c.lineId, month: c.month, amount_minor: c.amountMinor, edited: c.edited, refund_minor: c.refundMinor,
    old_amount_minor: c.before.amountMinor, old_edited: c.before.edited,
    old_refund_minor: c.before.refundMinor, old_refund_edited: c.before.refundEdited,
  }));
  const updated = await tx`
    update public.budget_line_months as m
       set amount_minor = x.amount_minor, edited = x.edited, refund_minor = x.refund_minor
      from jsonb_to_recordset(${tx.json(rows)}::jsonb) as x(
             line_id uuid, month smallint, amount_minor bigint, edited boolean, refund_minor bigint,
             old_amount_minor bigint, old_edited boolean, old_refund_minor bigint, old_refund_edited boolean)
     where m.line_id = x.line_id and m.month = x.month
       and m.amount_minor = x.old_amount_minor and m.edited = x.old_edited
       and m.refund_minor = x.old_refund_minor and m.refund_edited = x.old_refund_edited
  `;
  if (updated.count !== cells.length) {
    throw new ImportRefusal("Plan zmienił się w trakcie przebiegu. Nic nie zapisano; uruchom ponownie.");
  }
}

interface OctoberReport {
  result: Extract<OctoberResult, { ok: true }>;
  /** `fingerprintOf(result.cells)`. */
  fingerprint: string;
  names: Map<string, string>;
  retired: Set<string>;
  nextPlanExists: boolean;
}

async function octoberInTransaction(
  tx: postgres.TransactionSql, apply: boolean, now: Date, previewed: string | null,
): Promise<OctoberReport> {
  await requirePostgres(tx);
  await tx`select set_config('finhub.source', 'import', true)`;
  const none = tx``;
  // Global lock order (header): plan row, Y−1 lines, Y side rows, Y lines, Y+1 lines.
  const plans = await tx<{ id: string; status: string }[]>`
    select id, status from public.budget_plans where year = ${YEAR} ${apply ? tx`for no key update` : none}
  `;
  const plan = plans[0] ?? null;
  const refusal = octoberOnlyRefusal({ year: YEAR, now, plan });
  if (refusal !== null) throw new ImportRefusal(OCTOBER_REFUSALS[refusal]);
  const planId = plan!.id;

  const previousLines = await readYearLines(tx, YEAR - 1, apply ? tx`for share of l` : none);
  const sideRows = await tx<{ category_id: string; side: Side }[]>`
    select category_id, side from public.budget_category_sides where plan_id = ${planId}
     order by category_id ${apply ? tx`for no key update` : none}
  `;
  const lines = await readYearLines(tx, YEAR, apply ? tx`for no key update of l` : none);
  const nextLines = await readYearLines(tx, YEAR + 1, apply ? tx`for no key update of l` : none);
  const [nextPlan] = await tx<{ present: boolean }[]>`
    select exists(select 1 from public.budget_plans where year = ${YEAR + 1}) as present
  `;
  const members = await tx<{ category_id: string }[]>`
    select category_id from public.budget_drobne_members where plan_id = ${planId} order by category_id
  `;
  // categories.name / active: initial schema (20260918210515).
  const categoryRows = await tx<{ id: string; name: string; active: boolean }[]>`
    select id, name, active from public.categories order by id
  `;
  const categories = await readCategories(tx);
  const transactions = await readTransactions(tx, categories);
  const marks = await readMarks(tx);

  const previous = new Map(previousLines.filter((l) => l.kind === "category")
    .map((l) => [l.categoryId!, l.months.map((m) => m.amountMinor)]));
  const next = new Map(nextLines.filter((l) => l.kind === "category")
    .map((l): [string, OctoberNextLine] => [l.categoryId!, { lineId: l.lineId, refund: l.refund, months: l.months }]));
  const input: OctoberLine[] = lines.map((l) => ({
    ...l,
    previousAmounts: l.kind === "category" ? previous.get(l.categoryId!) ?? null : null,
    next: l.kind === "category" ? next.get(l.categoryId!) ?? null : null,
  }));
  const result = octoberOnly({
    year: YEAR,
    pieces: { rows: transactions.rows, ...marks, sides: new Map(sideRows.map((s) => [s.category_id, s.side])) },
    lines: input,
    drobneMembers: members.map((m) => m.category_id),
  });
  if (!result.ok) {
    throw new ImportRefusal("Brak kwot października: liczona waluta inna niż PLN (jak w Miesiącu). Nic nie zapisano.");
  }
  // The dry run is the basis (header): apply writes only the plan the preview showed.
  const fingerprint = fingerprintOf(result.cells);
  if (apply && fingerprint !== previewed) {
    throw new ImportRefusal("Plan zmienił się od podglądu — uruchom podgląd ponownie. Nic nie zapisano.");
  }
  // The money bound before writing (I12 does not fire for postgres), over the plans the cells change.
  const years = octoberBoundYears(YEAR, result.cells);
  const before: OctoberBoundPlan[] = [];
  for (const year of years) before.push(await readBoundPlan(tx, year));
  const refusedBefore = octoberMoneyRefusal(before, result.cells);
  if (refusedBefore !== null) throw new ImportRefusal(moneyRefusalText(refusedBefore));
  if (apply) {
    await writeOctober(tx, result.cells);
    // The same bound once more over what is now stored, under I12's own advisory lock per plan, in
    // year order, taken after every row lock and the write: a member's write that raises either plan
    // queues there at its commit and then counts this one, and one committed before is read here.
    for (const year of years) {
      await tx`
        select pg_advisory_xact_lock(hashtextextended('budget_plan_total:' || p.id::text, 0))
          from public.budget_plans p where p.year = ${year}
      `;
    }
    const after: OctoberBoundPlan[] = [];
    for (const year of years) after.push(await readBoundPlan(tx, year));
    const refusedAfter = octoberMoneyRefusal(after, []);
    if (refusedAfter !== null) throw new ImportRefusal(moneyRefusalText(refusedAfter));
  }
  return {
    result,
    fingerprint,
    names: new Map(categoryRows.map((c) => [c.id, c.name])),
    retired: new Set(categoryRows.filter((c) => !c.active).map((c) => c.id)),
    nextPlanExists: nextPlan!.present,
  };
}

/** A plan amount: signed by its value (a net can be below zero), grosze shown. */
function planAmount(minor: number): string {
  return `${minor < 0 ? MINUS_SIGN : ""}${formatMagnitude(minor)} zł`;
}

function printOctober(report: OctoberReport, apply: boolean, now: Date, clockFromEnv: boolean): void {
  const { result, names, retired } = report;
  const nameOf = (line: OctoberLineResult): string =>
    line.kind === "drobne" ? "Drobne wydatki" : names.get(line.categoryId!) ?? "(nieznana kategoria)";
  const byName = (a: OctoberLineResult, b: OctoberLineResult): number =>
    a.kind === "drobne" ? -1 : b.kind === "drobne" ? 1 : compareNames(nameOf(a), nameOf(b));
  const change = (oldMinor: number, newMinor: number): string =>
    `${planAmount(oldMinor)} → ${planAmount(newMinor)}${oldMinor === newMinor ? " (bez zmian)" : ""}`;
  const sides: [CountedSide, string][] = [["wydatki", "Wydatki"], ["przychody", "Przychody"]];

  console.log(`Plan: ${YEAR}; tryb „tylko październik”, wersja robocza.`);
  console.log(apply
    ? "Tryb: zapisano w jednej transakcji."
    : "Tryb: próba w transakcji tylko do odczytu; nic nie zapisano. Zapis: --apply z odciskiem z końca tego raportu.");
  console.log(`Zegar: ${warsawDate(now)} (Europe/Warsaw)${clockFromEnv ? ", z FINHUB_BUDGET_IMPORT_NOW" : ""}.`);
  console.log("Uwaga: raport zawiera kwoty planu; nie zapisuj go w repozytorium.");

  // Hand-edited October cells first, before the ordinary sections (round-2 brief point 2).
  const edited = result.lines.filter((l) => l.wasEdited).sort(byName);
  console.log(`Ręcznie wpisane komórki października, nadpisane (będą liczone, nie ręczne): ${edited.length}`);
  for (const line of edited) console.log(`  ${nameOf(line)} (${line.side === "wydatki" ? "Wydatki" : "Przychody"}): ${change(line.oldMinor, line.newMinor)}`);
  for (const [side, label] of sides) {
    const list = result.lines.filter((l) => l.side === side && !l.wasEdited).sort(byName);
    console.log(`Październik, ${label} (zapisana kwota → base net października): ${list.length}`);
    for (const line of list) console.log(`  ${nameOf(line)}: ${change(line.oldMinor, line.newMinor)}`);
  }

  const ownRefunds = result.lines.flatMap((line) => line.refunds.map((r) => ({ line, r })));
  console.log(`Zwroty linii ${YEAR}, które idą za kwotami (AC17–AC19; ręcznie wpisane bez zmian): ${ownRefunds.length}`);
  for (const { line, r } of ownRefunds) {
    console.log(`  ${nameOf(line)}, ${monthLabel(`${YEAR}-${String(r.month).padStart(2, "0")}`)}: ${change(r.oldMinor, r.newMinor)}`);
  }
  if (!report.nextPlanExists) {
    console.log(`Plan ${YEAR + 1}: brak; nic w nim się nie zmienia.`);
  } else {
    const nextRefunds = result.lines.flatMap((line) => (line.next?.refunds ?? []).map((r) => ({ line, r })));
    console.log(`Zwroty linii ${YEAR + 1} zależne od kwot ${YEAR} (pierwsze n miesięcy; ręcznie wpisane bez zmian): ${nextRefunds.length}`);
    for (const { line, r } of nextRefunds) {
      console.log(`  ${nameOf(line)}, ${monthLabel(`${YEAR + 1}-${String(r.month).padStart(2, "0")}`)}: ${change(r.oldMinor, r.newMinor)}`);
    }
  }
  console.log(`Linie kategorii poza planem, pominięte bez zmian: ${result.skippedOutside.length}`);
  const retiredChanged = result.lines.filter((l) =>
    l.categoryId !== null && retired.has(l.categoryId) && l.oldMinor !== l.newMinor);
  console.log(`Linie wycofanych kategorii ze zmienionym październikiem: ${retiredChanged.length}`);
  for (const [side, label] of sides) {
    console.log(`Razem październik, ${label}: ${change(result.totals[side].oldMinor, result.totals[side].newMinor)}`);
  }
  console.log(`${apply ? "Zapisane" : "Do zapisania"} komórki miesięcy: ${result.cells.length}`);
  console.log(`Odcisk planu zapisu: ${report.fingerprint}${apply ? " (zgodny z podglądem)" : ""}`);
  if (!apply) {
    console.log(`Zapis dokładnie tego planu: node scripts/budget-import-2026/index.ts --october-only --apply ${report.fingerprint}`);
  }
}

async function runOctober(args: Extract<Args, { mode: "october" }>): Promise<void> {
  // Before connecting: October has not ended (octoberOnlyRefusal checks it again in the transaction).
  if (!octoberClosed(YEAR, args.now)) throw new ImportRefusal(OCTOBER_REFUSALS["october-open"]);
  // Before connecting: --apply names the fingerprint of the dry run it writes (header).
  if (args.apply && args.fingerprint === null) {
    throw new ImportRefusal("--apply wymaga odcisku z podglądu: uruchom najpierw --october-only bez --apply, "
      + "przeczytaj raport i podaj --apply <odcisk>. Nic nie zapisano.");
  }
  if (args.fingerprint !== null && !FINGERPRINT.test(args.fingerprint)) {
    throw new ImportRefusal("Nieprawidłowy odcisk: to 16 znaków 0–9 a–f z podglądu. Nic nie zapisano.");
  }
  // Disable driver NOTICE output: it can contain stored values or connection information.
  const sql = postgres(args.dbUrl, { max: 1, onnotice: () => {} });
  let report: OctoberReport;
  try {
    report = args.apply
      ? await sql.begin((tx) => octoberInTransaction(tx, true, args.now, args.fingerprint))
      : await sql.begin("read only", (tx) => octoberInTransaction(tx, false, args.now, null));
  } finally {
    await sql.end({ timeout: 5 });
  }
  // Printed only after COMMIT (or the read-only transaction's end), as the import's report is.
  printOctober(report, args.apply, args.now, args.clockFromEnv);
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.mode === "october") return runOctober(args);
  let text: string;
  try { text = readFileSync(args.file, "utf8"); }
  catch { throw new ImportRefusal("Nie można odczytać pliku wejściowego. Import nie rozpoczął się."); }
  const rows = parseImport(text, args.extension);
  // Disable driver NOTICE output: it can contain stored values or connection information.
  const sql = postgres(args.dbUrl, { max: 1, onnotice: () => {} });
  let report: Report;
  try {
    // AC10: before anything is written, in its own read-only transaction; no transaction is open
    // while --apply waits for „tak”.
    const ingUncategorised = await sql.begin("read only", (tx) => readIngUncategorised(tx));
    printIngCheck(ingUncategorised);
    if (args.apply && (ingUncategorised === null || ingUncategorised > 0) && !await confirmed()) {
      throw new ImportRefusal("Import przerwany: brak potwierdzenia „tak”. Nic nie zapisano.");
    }
    report = args.apply
      ? await sql.begin((tx) => importInTransaction(tx, rows, true))
      : await sql.begin("read only", (tx) => importInTransaction(tx, rows, false));
  } finally {
    await sql.end({ timeout: 5 });
  }
  // Never print planned counts as committed counts before the deferred checks and COMMIT.
  printReport(report, args.apply);
}

main().catch((error: unknown) => {
  console.error(error instanceof ImportRefusal ? error.message : "Import przerwany. Transakcja nie została zatwierdzona; szczegóły błędu ukryto, aby chronić dane.");
  process.exitCode = 1;
});
