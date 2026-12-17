import { createClient } from "@/lib/supabase/server";
import { monthRange } from "@shared/calendar.ts";
import type { Direction } from "@shared/money.ts";
import type { ListRow } from "@shared/transactions/filter.ts";
import { compareNames } from "@shared/text/names.ts";
import { toColorGroup, type ColorGroup } from "@/components/category-drawer/colours";
import { visibleTransactions } from "./visibility";
import { newAmong, readSeenMember, sharedClearedLookup, type ClearedLookup } from "@/lib/seen/state";
import type { SeenMember } from "@shared/seen/rule.ts";
import { commentsOf, hasComment, readMemberNames, type EmbeddedComment, type MemberNames } from "@/lib/comments/read";
import type { CommentView } from "@/lib/comments/view";
import { early, once } from "@/lib/early";
import { nameClosure, readClosureRow, type Closure, type ClosureRow } from "@/lib/month-lock/closed";
import { readChangedAfterClose } from "@/lib/month-lock/changes";
import { readGapIds } from "@/lib/pairs/gaps";
import { readPartnerAccounts } from "@/lib/pairs/links";
import { accountColour, accountLabel, type AccountColour } from "./accounts";
import { BUDGET_EMBEDS, budgetMarksOf, type BudgetMarks, type EmbeddedBudget } from "./budget-marks";

// Everything the Transakcje screen reads for one month, through the signed-in user's own
// session: the row-level policies decide what comes back, and there is no service role anywhere
// in `src/`. Nothing here filters, sorts or totals; the pure rules in `_shared` do that on the
// rows this returns. The reads across months — the stream, search, „Wszystkie bez kategorii" — are
// `stream.ts`.

export interface CategoryChoice {
  id: string;
  name: string;
  active: boolean;
  isOwnTransfer: boolean;
  /** `categories.counts_in_totals` (#145): `false` for a category whose rows count in no total
   * („Wypłata gotówki”). Absent reads as `true`; `choicesOf` always sets it. */
  countsInTotals?: boolean;
  /** The colour group of the category's badge and dots (AC44). */
  colorGroup: ColorGroup;
}

export interface AccountChoice {
  id: string;
  name: string;
  colour: AccountColour;
}

export interface MonthData {
  /** Every transaction of the month, newest first: resolved date, then id, both descending. The
   * by-category view keeps this order among the rows of one day. */
  rows: ListRow[];
  /** The ids, among `rows`, of card holds that are still pending (job 5, §4.2): drawn with an
   * hourglass, and counted by the closing checklist. A plain array: this crosses to the client. */
  pendingIds: string[];
  /** The ids, among `rows`, that are new to the signed-in member (job 2, spec §6.2): drawn with
   * the slate highlight. Decided by `_shared/seen/rule.ts`. A plain array: it crosses to the client. */
  newIds: string[];
  /** The comments of `rows`, by transaction id, drawn for the signed-in member (job 2, §4.2). A row
   * without one is absent. Optional so that a screen that never draws a comment line need not
   * read them. */
  comments?: Record<string, CommentView>;
  /** For a row that is one side of an own-transfer pair: the account of the other side, by
   * transaction id (sosna spec AC31, „↔ …"). Optional so that a screen that draws no list need
   * not read it; a row without an entry is drawn without the line. */
  partnerAccounts?: Record<string, string>;
  /** The budget marks of the rows that have any (#204: the item a piece is pinned to, a one-off
   * flag), by transaction id. Optional like `comments`: a screen that draws no list need not read
   * them, and a row without an entry is drawn without them. */
  budgetMarks?: Record<string, BudgetMarks>;
  categories: CategoryChoice[];
  accounts: AccountChoice[];
}

// PostgREST returns at most `max_rows` (1000, supabase/config.toml) per request, and answers a
// larger `limit` with the first 1000 without saying so. A month is a few hundred rows, but a
// silently cut month would be a wrong total, so the month is read in windows until one comes back
// short.
const WINDOW = 1000;

export type Supabase = Awaited<ReturnType<typeof createClient>>;

/** The columns of a transaction that the list's rules read — filters, search, sums, the keyset —
 * and nothing else: what a read that only counts, sums or picks ids needs (`SLIM_COLUMNS`). */
export interface ListRecord {
  id: string;
  /** `null` is a cash entry (`origin = 'manual'`): it has no bank account (§6.1). */
  account_id: string | null;
  transaction_date_resolved: string;
  amount_minor: number;
  currency: string;
  direction: Direction;
  description_raw: string | null;
  merchant_display: string | null;
  category_id: string | null;
  excluded_from_totals: boolean;
  /** The row's comment, embedded; `null` (or absent) for none. Only its text is read here. */
  transaction_comments?: { body: string } | { body: string }[] | null;
  /** Embedded part comments for search and "Z komentarzem" (CZĘŚCI §7). Their order is irrelevant
   * to these predicates; `part` preserves each comment's identity, including the remainder. */
  transaction_part_comments?: { part: string | null; body: string }[];
  /** Embedded (one-to-one through the primary key): a row here is one side of an own-transfer
   * pair; `null` when unpaired. */
  transaction_pair_members?: { pair_id: string } | null;
  /** Embedded (one-to-many): the transaction's extra split parts, in no order (known trap 5;
   * `split.ts` sorts); empty for a plain transaction. */
  transaction_split_parts?: { category_id: string; amount_minor: number }[];
}

export interface TransactionRecord extends ListRecord, EmbeddedBudget {
  hold_state: string | null;
  inserted_at: string;
  /** `upload` is a row of an uploaded Sosna file; it is listed like a bank row. */
  origin: "bank" | "manual" | "upload";
  created_by: string | null;
  /** The row's comment, embedded by `TRANSACTION_COLUMNS`; `null` for none. */
  transaction_comments?: EmbeddedComment;
}

export const TRANSACTION_COLUMNS =
  "id, account_id, transaction_date_resolved, amount_minor, currency, direction, description_raw, merchant_display, category_id, excluded_from_totals, hold_state, inserted_at, origin, created_by, transaction_comments(body, updated_by, updated_at), transaction_part_comments(part, body), transaction_pair_members(pair_id), transaction_split_parts(category_id, amount_minor)";

/** `TRANSACTION_COLUMNS` and the budget embeds (#204): for the reads whose rows a list draws
 * (`TransactionRow`), so the pin and the one-off flag come in the rows' own select, not in a request
 * of their own. */
export const ROW_COLUMNS = `${TRANSACTION_COLUMNS}, ${BUDGET_EMBEDS}`;

/** Every column a rule reads (`ListRecord`), and no more: for the reads that only filter, count,
 * sum or collect ids — the search summary, the day nets, „Wszystkie bez kategorii", a check that a
 * row exists beyond a page. Keeps whole and part comment text (search, „Z komentarzem"), the pair (a paired
 * row is outside totals) and the split parts (a part's amount and category). */
export const SLIM_COLUMNS =
  "id, account_id, transaction_date_resolved, amount_minor, currency, direction, description_raw, merchant_display, category_id, excluded_from_totals, transaction_comments(body), transaction_part_comments(part, body), transaction_pair_members(pair_id), transaction_split_parts(category_id, amount_minor)";

interface CategoryRecord {
  id: string;
  name: string;
  active: boolean;
  is_own_transfer: boolean;
  counts_in_totals: boolean;
  color_group: string;
}

interface AccountRecord {
  id: string;
  kind: string;
  /** Set on an uploaded account only, which has no connection. */
  display_name: string | null;
  bank_connections: { institution_name: string } | null;
}

/**
 * One `accounts` row with every column a screen of one render draws from it (#114): the choices
 * (`AccountRecord`), Home's balance cards (`currency`, `connection_id`, `balances`), the uploaded
 * accounts (`own_number`; `kind` and `connection_id` are their filter, applied in code) and the gap
 * coverage (`own_number`, `connection_id`, the connection's last sync). Unfiltered, like every read
 * it replaces but the uploaded one, so each of them gets exactly the rows it read before.
 */
export interface AccountRow extends AccountRecord {
  currency: string;
  own_number: string | null;
  connection_id: string | null;
  bank_connections: { institution_name: string; last_successful_sync_at: string | null } | null;
  /** `reference_date` and `fetched_at` are what Home dates an expired bank's last balance with (#190). */
  balances: {
    balance_type: "ITBD" | "ITAV";
    amount_minor: number;
    currency: string;
    reference_date?: string | null;
    fetched_at?: string;
  }[];
}

const ACCOUNT_COLUMNS =
  "id, kind, currency, display_name, own_number, connection_id, bank_connections(institution_name, last_successful_sync_at), balances(balance_type, amount_minor, currency, reference_date, fetched_at)";

/** Every account the member may see, with `ACCOUNT_COLUMNS`. */
export async function readAccountRows(supabase: Supabase): Promise<AccountRow[]> {
  const { data, error } = await supabase.from("accounts").select(ACCOUNT_COLUMNS);
  if (error) throw new Error(`accounts: ${error.message}`);
  return data as unknown as AccountRow[];
}

/** Every category, in windows: a map that silently stopped at PostgREST's 1000 rows would treat an
 * own-transfer category (or one that counts in no total) past the cut as an ordinary one and put its
 * rows into the sums (3a verifier). */
export async function readCategories(supabase: Supabase): Promise<CategoryRecord[]> {
  const records: CategoryRecord[] = [];
  for (let offset = 0; ; offset += WINDOW) {
    const { data, error } = await supabase
      .from("categories")
      .select("id, name, active, is_own_transfer, counts_in_totals, color_group")
      .order("id", { ascending: true })
      .range(offset, offset + WINDOW - 1);
    if (error) throw new Error(`categories: ${error.message}`);
    const window = data as CategoryRecord[];
    records.push(...window);
    if (window.length < WINDOW) return records;
  }
}

export interface Choices {
  categories: CategoryChoice[];
  accounts: AccountChoice[];
}

/** The categories and accounts a row is drawn with. */
export async function loadChoices(supabase: Supabase): Promise<Choices> {
  const accounts = early(
    (async () => {
      const result = await supabase.from("accounts").select("id, kind, display_name, bank_connections(institution_name)");
      if (result.error) throw new Error(`accounts: ${result.error.message}`);
      return result.data as unknown as AccountRecord[];
    })(),
  );
  return choicesOf(supabase, accounts);
}

/** `loadChoices`, with the accounts taken from a read the caller already started (a render's one
 * `accounts` read, `readAccountRows`). The categories are read here, alongside it. */
export async function choicesOf(supabase: Supabase, accountRecords: Promise<readonly AccountRecord[]>): Promise<Choices> {
  const [categoryRecords, accountRows] = await Promise.all([readCategories(supabase), accountRecords]);

  const categories: CategoryChoice[] = categoryRecords
    .map((row) => ({
      id: row.id,
      name: row.name,
      active: row.active,
      isOwnTransfer: row.is_own_transfer,
      countsInTotals: row.counts_in_totals,
      colorGroup: toColorGroup(row.color_group),
    }))
    .sort((a, b) => compareNames(a.name, b.name));
  const accounts: AccountChoice[] = accountRows
    .map((row) => ({
      id: row.id,
      name: accountLabel(row.bank_connections?.institution_name ?? null, row.kind, row.display_name),
      colour: accountColour(row.bank_connections?.institution_name ?? null, row.kind, row.display_name),
    }))
    .sort((a, b) => compareNames(a.name, b.name));
  return { categories, accounts };
}

function visibleQuery(supabase: Supabase, columns: string) {
  return visibleTransactions(supabase.from("transactions").select(columns));
}
type TransactionQuery = ReturnType<typeof visibleQuery>;

/** Every visible transaction that `narrow` leaves, newest first (resolved date, then id), read in
 * windows until one comes back short. `columns` is `ROW_COLUMNS` for a list that draws the rows. */
export async function readTransactions(
  supabase: Supabase,
  narrow: (query: TransactionQuery) => TransactionQuery,
  columns: string = TRANSACTION_COLUMNS,
): Promise<TransactionRecord[]> {
  const records: TransactionRecord[] = [];
  for (let offset = 0; ; offset += WINDOW) {
    const { data, error } = await narrow(visibleQuery(supabase, columns))
      // A total order, so a window boundary cannot fall between two rows that tie on the date.
      .order("transaction_date_resolved", { ascending: false })
      .order("id", { ascending: false })
      .range(offset, offset + WINDOW - 1);
    if (error) throw new Error(`transactions: ${error.message}`);
    const window = data as unknown as TransactionRecord[];
    records.push(...window);
    if (window.length < WINDOW) break;
  }
  return records;
}

export function toListRow(record: ListRecord, categoryFlags: ReadonlyMap<string, CategoryFlags>): ListRow {
  const embedded = record.transaction_comments;
  const comment = Array.isArray(embedded) ? embedded[0] : embedded;
  const flags = record.category_id === null ? undefined : categoryFlags.get(record.category_id);
  return {
    id: record.id,
    accountId: record.account_id,
    resolvedDate: record.transaction_date_resolved,
    amountMinor: record.amount_minor,
    currency: record.currency,
    direction: record.direction,
    merchantDisplay: record.merchant_display,
    descriptionRaw: record.description_raw,
    categoryId: record.category_id,
    categoryIsOwnTransfer: flags?.ownTransfer === true,
    categoryOutsideTotals: flags?.outsideTotals === true,
    excludedFromTotals: record.excluded_from_totals,
    paired: record.transaction_pair_members != null,
    extraParts: (record.transaction_split_parts ?? []).map((part) => ({
      categoryId: part.category_id,
      amountMinor: part.amount_minor,
      // #145: the part's own category's flag, not the remainder's (`split.ts`). Only when set, so a
      // part that counts reads as it did before the flag.
      ...(categoryFlags.get(part.category_id)?.outsideTotals === true ? { categoryOutsideTotals: true } : {}),
    })),
    // The comment's text: search reads it, and „Z komentarzem" asks whether it says something
    // (transaction list spec §4.5, §4.8).
    comment: comment?.body ?? null,
    partComments: (record.transaction_part_comments ?? []).map(({ part, body }) => ({ part, body })),
  };
}

/** The ids, among `records`, that are new to `member` (spec §6.2), by the one rule. `cleared`, when
 * given, is the render's shared lookup (`SharedReads.cleared`). */
export async function newIdsOf(
  supabase: Supabase,
  member: SeenMember,
  records: readonly TransactionRecord[],
  cleared?: ClearedLookup,
): Promise<string[]> {
  const fresh = await newAmong(
    supabase,
    member,
    records.map((record) => ({
      id: record.id,
      insertedAt: record.inserted_at,
      origin: record.origin,
      createdBy: record.created_by,
    })),
    cleared,
  );
  return fresh.map((row) => row.id);
}

/** What a row reads of its category to decide whether it counts (`_shared/month/net.ts`). */
export interface CategoryFlags {
  /** `categories.is_own_transfer`. */
  ownTransfer: boolean;
  /** `categories.counts_in_totals = false` (#145). */
  outsideTotals: boolean;
}

export function categoryFlagsMap(categories: readonly CategoryChoice[]): Map<string, CategoryFlags> {
  return new Map(
    categories.map((category) => [
      category.id,
      { ownTransfer: category.isOwnTransfer, outsideTotals: category.countsInTotals === false },
    ]),
  );
}

export interface LoadOptions {
  /** Only the transactions listed in the month that were inserted or changed after it was closed
   * (soft close, AC8). Ignored for a month that is not closed. */
  changedAfterClose?: boolean;
  /** Only the month's own-transfer gaps (sosna spec AC36), by the same rule as the checklist. */
  gapsOnly?: boolean;
}

/** Whether any of `records` is one side of an own-transfer pair. */
function anyPaired(records: readonly TransactionRecord[]): boolean {
  return records.some((record) => record.transaction_pair_members != null);
}

/** The other side's account of every paired record; nothing is read when none is paired. `partners`,
 * when given, is the render's shared read (`SharedReads.partners`). */
export async function partnerAccountsOf(
  supabase: Supabase,
  records: readonly TransactionRecord[],
  partners: () => Promise<Record<string, string>> = () => readPartnerAccounts(supabase),
): Promise<Record<string, string>> {
  if (!anyPaired(records)) return {};
  return partners();
}

/**
 * The reads that several loaders of one render ask in the same words (#114): Miesiąc's two months,
 * Transakcje's month and its opening page. Each is started at its first use and shared after, so a
 * table is read once per render, not once per loader. Created by the render, dropped with it:
 * nothing is kept across requests or members, and every read is under the member's own session.
 */
export interface SharedReads {
  supabase: Supabase;
  /** `readAccountRows`: the render's one `accounts` read. */
  accounts: () => Promise<AccountRow[]>;
  choices: () => Promise<Choices>;
  member: () => Promise<SeenMember>;
  names: () => Promise<MemberNames>;
  partners: () => Promise<Record<string, string>>;
  cleared: ClearedLookup;
  /** The month's `closed_months` row: what the change-after-close ids are measured from. */
  closureRow: (month: string) => Promise<ClosureRow | null>;
  /** `readClosure`: the row with the closer's name, which waits for the row and no more. */
  closure: (month: string) => Promise<Closure | null>;
  changedAfterClose: (month: string, closedAt: string) => Promise<Set<string>>;
  gapIds: () => Promise<Set<string>>;
}

export function sharedReads(supabase: Supabase): SharedReads {
  const accounts = once(() => readAccountRows(supabase));
  const closureRows = new Map<string, () => Promise<ClosureRow | null>>();
  const closures = new Map<string, () => Promise<Closure | null>>();
  const changed = new Map<string, () => Promise<Set<string>>>();
  const keyed = <T>(map: Map<string, () => Promise<T>>, key: string, read: () => Promise<T>): Promise<T> => {
    let shared = map.get(key);
    if (shared === undefined) {
      shared = once(read);
      map.set(key, shared);
    }
    return shared();
  };
  const closureRow = (month: string) => keyed(closureRows, month, () => readClosureRow(supabase, month));
  return {
    supabase,
    accounts,
    choices: once(() => choicesOf(supabase, accounts())),
    member: once(() => readSeenMember(supabase)),
    names: once(() => readMemberNames(supabase)),
    partners: once(() => readPartnerAccounts(supabase)),
    cleared: sharedClearedLookup(supabase),
    closureRow,
    closure: (month) =>
      keyed(closures, month, async () => {
        const row = await closureRow(month);
        return row === null ? null : nameClosure(supabase, row);
      }),
    changedAfterClose: (month, closedAt) =>
      keyed(changed, `${month} ${closedAt}`, () => readChangedAfterClose(supabase, month, closedAt)),
    gapIds: once(() => readGapIds(supabase, accounts())),
  };
}

/**
 * Every row of `month` with what it is drawn with. `reads`, when given, is the render's shared reads
 * (another loader of the same render asks some of the same questions); absent, this call has its own.
 *
 * The reads go out in two rounds (#114): first the month's rows together with the categories, the
 * accounts, the member's seen state and — under a filter — the closure or the gap ids; then, from the
 * rows, the cleared ids, the commenters' names and the pairs. Only the change-after-close ids wait for
 * the closure they are measured from. The cleared ids, names and pairs are asked for the month's rows
 * before an id filter narrows them: the answer per row is the same, and it is then taken for the rows
 * the filter keeps, so what is returned is what reading them after the filter returned.
 */
export async function loadMonth(month: string, options: LoadOptions = {}, reads?: SharedReads): Promise<MonthData> {
  const shared = reads ?? sharedReads(await createClient());
  const { supabase } = shared;
  const { from, toExclusive } = monthRange(month);

  const choices = shared.choices();
  const member = shared.member();
  // Measured from the stored row: the closer's name is not waited for.
  const closure = options.changedAfterClose === true ? shared.closureRow(month) : null;
  const changed =
    closure === null
      ? null
      : early(closure.then((found) => (found === null ? null : shared.changedAfterClose(month, found.closed_at))));
  const gaps = options.gapsOnly === true ? shared.gapIds() : null;
  const all = await readTransactions(
    supabase,
    (query) => query.gte("transaction_date_resolved", from).lt("transaction_date_resolved", toExclusive),
    ROW_COLUMNS,
  );

  // Started from every row of the month; each answer is per row (see above).
  const newIds = early(member.then((seen) => newIdsOf(supabase, seen, all, shared.cleared)));
  if (all.some(hasComment)) shared.names();
  if (anyPaired(all)) shared.partners();

  let records = all;
  const changedIds = await changed;
  if (changedIds !== null) records = records.filter((record) => changedIds.has(record.id));
  if (gaps !== null) {
    const gapIds = await gaps;
    records = records.filter((record) => gapIds.has(record.id));
  }

  const [{ categories, accounts }, freshAll, comments, partnerAccounts] = await Promise.all([
    choices,
    newIds,
    commentsOf(supabase, records, shared.names),
    partnerAccountsOf(supabase, records, shared.partners),
  ]);
  const flags = categoryFlagsMap(categories);
  const rows = records.map((record) => toListRow(record, flags));
  const pendingIds = records.filter((r) => r.hold_state === "pending").map((r) => r.id);
  const kept = new Set(records.map((record) => record.id));
  const freshIds = freshAll.filter((id) => kept.has(id));

  const budgetMarks = budgetMarksOf(records);
  return { rows, pendingIds, newIds: freshIds, comments, partnerAccounts, budgetMarks, categories, accounts };
}
