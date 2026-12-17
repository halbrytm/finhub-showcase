import { createClient } from "@/lib/supabase/server";
import { monthRange } from "@shared/calendar.ts";
import { early } from "@/lib/early";
import {
  applyFilters,
  CASH_ACCOUNT,
  foldForSearch,
  selectedAccounts,
  type ListFilters,
  type MatchedRow,
} from "@shared/transactions/filter.ts";
import { compareRows, PAGE_SIZE, type Cursor } from "@shared/transactions/keyset.ts";
import type { SeenMember } from "@shared/seen/rule.ts";
import { commentsOf } from "@/lib/comments/read";
import {
  categoryFlagsMap,
  type CategoryFlags,
  type Choices,
  loadMonth,
  newIdsOf,
  partnerAccountsOf,
  sharedReads,
  ROW_COLUMNS,
  SLIM_COLUMNS,
  toListRow,
  type ListRecord,
  type MonthData,
  type SharedReads,
  type Supabase,
  type TransactionRecord,
} from "./data";
import { budgetMarksOf } from "./budget-marks";
import type { PageRequest } from "./cursor";
import { activeFilterCount } from "./filters-screen";
import { DEFAULT_SORT, isOneMonth, openingDay, parseListQuery, shiftDay, type ListQuery, type Params } from "./query";
import {
  buildListPage,
  buildMonthPage,
  buildSearchSummary,
  type PageView,
  type SearchSummaryView,
} from "./view";
import { visibleTransactions } from "./visibility";

// The list's reads across months (transaction list spec §4.2, §4.3, §4.8, §4.9; task 3a): the
// stream's pages in both directions, a range of it, the search summary and „Wszystkie bez
// kategorii". I/O only, through the signed-in member's own session (RLS decides what comes back).
//
// THE RULE OF THE TWO LAYERS. SQL narrows; `_shared` decides. Every read goes to the database with
// predicates that keep at least every row `applyFilters` would keep — the visibility rule, the
// keyset, the one month in one-month mode, and, where they are exactly a column, direction,
// accounts, the amount range and „Bez kategorii" (`narrow`) — and `applyFilters` (unchanged
// `_shared`) is then applied to what came back, with the real query. So a row SQL lets through
// wrongly is still dropped, and SQL's one duty is never to drop a row `_shared` would keep. Sums are
// `_shared`'s (`dayNet`, `sumOfResult`, through `view.ts`), never SQL's.
//
// A search (a query that folds to something) reads through `search_transactions` (migration
// 20261014100000), which returns the transactions whose merchant, bank description or comment
// contains the folded text; otherwise the reads go to `transactions` as before. The function
// returns the table's own row type, so the select, the embeds, the visibility filter, the order
// and the range are the same on both.
//
// PostgREST returns at most 1000 rows per request without saying so (known trap 4): every read here
// goes in keyset windows of at most `WINDOW` rows until one comes back short, never trusting one
// request to hold everything.
//
// The by-category and amount sorts keep reading the whole month (`loadMonth`, as before task 3a);
// they are answered by `buildMonthPage` over it.

const WINDOW = 1000;

/** The nil uuid: below every id, so `(day, NIL)` sits just before the first row of `day`. */
const NIL_ID = "00000000-0000-0000-0000-000000000000";

const DATE = "transaction_date_resolved";

type Direction = "older" | "newer";

/** Where a read starts: a key, and whether the row at that key itself is included. */
interface Edge {
  cursor: Cursor;
  inclusive: boolean;
}

/** What the list's reads are bounded by, for one address. */
interface Scope {
  filters: ListFilters;
  /** The query folds to something: the reads go through `search_transactions`. */
  searching: boolean;
  /** The list is narrowed: a search, or any filter the filter button counts (`activeFilterCount`).
   * A narrowed list has the count and sum above it and a sum on each month line (#231). */
  narrowed: boolean;
  /** One-month mode (§4.3): the month's half-open range of dates; `null` in the stream. */
  month: { from: string; toExclusive: string } | null;
}

/** In one-month mode under `zmienione=1` (closed month) or `bez-pary=1`: the only ids the list may
 * show, as `loadMonth` intersects them; `null` for no such filter. Apart from `Scope`: no read's SQL
 * depends on it, so the rows are asked for while it is still being read (#114). */
type Only = ReadonlySet<string> | null;

/** The PostgREST builder, as far as the reads here use it. The Supabase builder's type is generic
 * over the whole schema, and the table read and the RPC read have different ones; both return
 * themselves from every method below (see `visibility.ts` for why this is structural). */
interface Narrowable extends PromiseLike<{ data: unknown; error: { message: string } | null }> {
  or(filters: string): Narrowable;
  eq(column: string, value: string): Narrowable;
  gte(column: string, value: string | number): Narrowable;
  gt(column: string, value: string | number): Narrowable;
  lte(column: string, value: string | number): Narrowable;
  lt(column: string, value: string | number): Narrowable;
  in(column: string, values: readonly string[]): Narrowable;
  is(column: string, value: null): Narrowable;
  order(column: string, options: { ascending: boolean }): Narrowable;
  limit(count: number): Narrowable;
}

function source(supabase: Supabase, scope: Scope, columns: string): Narrowable {
  const base = scope.searching
    ? supabase.rpc("search_transactions", { p_query: scope.filters.query }).select(columns)
    : supabase.from("transactions").select(columns);
  return visibleTransactions(base) as unknown as Narrowable;
}

/**
 * The SQL side of the filters: each predicate here keeps every row `applyFilters` keeps.
 * Direction, accounts and the amount range are exactly a column (`filter.ts`: Kierunek is the stored
 * direction, Konto the account or none for cash, Kwota the whole unsigned amount); „Bez kategorii"
 * needs no category (`isUncategorised` also leaves out rows outside totals, which `_shared` drops).
 * Search, Kategoria, Własne and Z komentarzem are `_shared`'s alone. Account values are uuids or
 * `gotowka` (`parseListQuery` keeps nothing else), so they are safe in a filter string.
 */
function narrow(query: Narrowable, scope: Scope): Narrowable {
  let narrowed = query;
  if (scope.month !== null) {
    narrowed = narrowed.gte(DATE, scope.month.from).lt(DATE, scope.month.toExclusive);
  }
  const { filters } = scope;
  if (filters.direction === "debit") narrowed = narrowed.eq("direction", "DBIT");
  if (filters.direction === "credit") narrowed = narrowed.eq("direction", "CRDT");
  const accounts = selectedAccounts(filters);
  if (accounts.size > 0) {
    const ids = [...accounts].filter((account) => account !== CASH_ACCOUNT);
    const cash = accounts.has(CASH_ACCOUNT);
    if (ids.length > 0 && cash) narrowed = narrowed.or(`account_id.in.(${ids.join(",")}),account_id.is.null`);
    else if (ids.length > 0) narrowed = narrowed.in("account_id", ids);
    else narrowed = narrowed.is("account_id", null);
  }
  if (filters.fromMinor !== null) narrowed = narrowed.gte("amount_minor", filters.fromMinor);
  if (filters.toMinor !== null) narrowed = narrowed.lte("amount_minor", filters.toMinor);
  if (filters.uncategorised) narrowed = narrowed.is("category_id", null);
  return narrowed;
}

/** The keyset as one PostgREST `or`: the rows past `edge` going `direction` — `(date, id) <
 * (d, i)` older, `>` newer, `<=`/`>=` when the edge's own row is included. The cursor's date and id
 * were checked (`cursor.ts`) or made here, never taken raw from a request. */
function keyset(edge: Edge, direction: Direction): string {
  const { date, id } = edge.cursor;
  const strict = direction === "older" ? "lt" : "gt";
  const onDay = edge.inclusive ? (direction === "older" ? "lte" : "gte") : strict;
  return `${DATE}.${strict}.${date},and(${DATE}.eq.${date},id.${onDay}.${id})`;
}

function keyOf(record: ListRecord): Cursor {
  return { date: record.transaction_date_resolved, id: record.id };
}

/** Bounds a read carries besides the scope: where it starts, where it must stop (a range's other
 * end, included), and a span of days. */
interface Bounds {
  stop?: Cursor;
  days?: { from: string; to: string };
}

type Read<R> = (edge: Edge | null, limit: number) => Promise<R[]>;

/** One window of rows going `direction` from an edge, in list order for that direction (newest
 * first going older, oldest first going newer), at most `limit`. */
function reader<R extends ListRecord>(
  supabase: Supabase,
  scope: Scope,
  columns: string,
  direction: Direction,
  bounds: Bounds = {},
): Read<R> {
  return async (edge, limit) => {
    let query = narrow(source(supabase, scope, columns), scope);
    if (edge !== null) query = query.or(keyset(edge, direction));
    if (bounds.stop !== undefined) {
      // The range's far end, included: going older, nothing below it.
      query = query.or(keyset({ cursor: bounds.stop, inclusive: true }, direction === "older" ? "newer" : "older"));
    }
    if (bounds.days !== undefined) query = query.gte(DATE, bounds.days.from).lte(DATE, bounds.days.to);
    const ascending = direction === "newer";
    const { data, error } = await query
      .order(DATE, { ascending })
      .order("id", { ascending })
      .limit(limit);
    if (error) throw new Error(`transactions: ${error.message}`);
    return data as R[];
  };
}

/** What the list keeps of a window: the id-set filters of one-month mode, then `applyFilters`. */
type Keep = (records: readonly ListRecord[]) => MatchedRow[];

function keeper(only: Only, categoryFlags: ReadonlyMap<string, CategoryFlags>, filters: ListFilters): Keep {
  return (records) => {
    const listed = only === null ? records : records.filter((record) => only.has(record.id));
    return applyFilters(
      listed.map((record) => toListRow(record, categoryFlags)),
      filters,
    );
  };
}

interface Collected<R> {
  /** The kept rows, in the order read. */
  kept: MatchedRow[];
  /** Every record read, by id. */
  records: Map<string, R>;
  /** More than `want` rows were kept, so at least one lies beyond the first `want`. */
  more: boolean;
}

/**
 * Reads window after window from `start` until more than `want` rows are kept or the rows run out.
 * The first window holds `want + 1` rows (enough when nothing is dropped), the next ones `WINDOW`;
 * each starts after the last row read (keyset, never an offset). The first window is asked for
 * before `keep` is ready, so it travels with whatever `keep` waits for.
 */
async function collect<R extends ListRecord>(
  read: Read<R>,
  start: Edge | null,
  want: number,
  keep: Keep | Promise<Keep>,
): Promise<Collected<R>> {
  const kept: MatchedRow[] = [];
  const records = new Map<string, R>();
  let limit = Math.min(WINDOW, want + 1);
  let pending = read(start, limit);
  const decide = await keep;
  for (;;) {
    const window = await pending;
    for (const record of window) records.set(record.id, record);
    kept.push(...decide(window));
    if (kept.length > want) return { kept, records, more: true };
    const last = window.at(-1);
    if (window.length < limit || last === undefined) return { kept, records, more: false };
    limit = WINDOW;
    pending = read({ cursor: keyOf(last), inclusive: false }, limit);
  }
}

/** Every row of the scope that `bounds` and `start` leave, kept, in windows. */
async function collectAll(
  supabase: Supabase,
  scope: Scope,
  keep: Keep | Promise<Keep>,
  bounds: Bounds = {},
): Promise<MatchedRow[]> {
  const read = reader<ListRecord>(supabase, scope, SLIM_COLUMNS, "older", bounds);
  return (await collect(read, null, Number.POSITIVE_INFINITY, keep)).kept;
}

/** Whether any row of the scope lies past `edge` going `direction`. */
async function anyBeyond(
  supabase: Supabase,
  scope: Scope,
  edge: Edge,
  direction: Direction,
  keep: Promise<Keep>,
): Promise<boolean> {
  const read = reader<ListRecord>(supabase, scope, SLIM_COLUMNS, direction);
  return (await collect(read, edge, 0, keep)).more;
}

/** The scope as soon as it is known — it waits for the closure only under `zmienione=1`, where the
 * closure decides one-month mode — and the id filter, which may still be reading. */
async function resolveScope(reads: SharedReads, query: ListQuery): Promise<{ scope: Scope; only: Promise<Only> }> {
  // Only whether the month is closed and when: the stored row, not the closer's name.
  const closure = query.changed === true ? await reads.closureRow(query.month) : null;
  const oneMonth = isOneMonth(query, closure !== null);
  let only: Promise<Only> = Promise.resolve(null);
  if (oneMonth) {
    only = early(
      Promise.all([
        closure !== null ? reads.changedAfterClose(query.month, closure.closed_at) : null,
        query.gaps === true ? reads.gapIds() : null,
      ]).then(([changed, gaps]) => {
        if (changed !== null && gaps !== null) return new Set([...changed].filter((id) => gaps.has(id)));
        return changed ?? gaps;
      }),
    );
  }
  return {
    scope: {
      filters: query.filters,
      searching: foldForSearch(query.filters.query) !== "",
      // `zmienione` counts only on a closed month; `closure` is read exactly when `zmienione` is on.
      narrowed:
        foldForSearch(query.filters.query) !== "" || activeFilterCount(query, closure !== null) > 0,
      month: oneMonth ? monthRange(query.month) : null,
    },
    only,
  };
}

/** The scope and the rule of what is kept, the rule as soon as the categories and the id filter are
 * read. */
function prepare(reads: SharedReads, query: ListQuery) {
  const choices = reads.choices();
  const resolved = early(resolveScope(reads, query));
  const keep = Promise.all([resolved, choices]).then(async ([{ only }, { categories }]) =>
    keeper(await only, categoryFlagsMap(categories), query.filters),
  );
  return { reads, choices, scope: early(resolved.then(({ scope }) => scope)), keep: early(keep) };
}

/**
 * One page of the list for the address `params` (task 3a):
 *  - `opening`: the rows dated on or before the last day of `miesiac` (absent: today in Warsaw), at
 *    most `PAGE_SIZE`, newest first; in one-month mode, the month from its newest row.
 *  - `older` (`po`): the `PAGE_SIZE` rows strictly older than the cursor, newest first.
 *  - `newer` (`przed`): the `PAGE_SIZE` rows strictly newer than the cursor and closest to it,
 *    newest first.
 *  - `range`: every row between the two cursors, both inclusive, newest first.
 * Every count is after `applyFilters`: when it drops rows, further windows are read until the page
 * is full or the rows run out, so `next` is `null` only at the true end and `previous` only at the
 * true top. `dayNets` covers every matching row of each date on the page (AC34); `state` is each
 * row's server state. `now` decides "today" and the current month, as in `parseListQuery`.
 *
 * Under a search (task 3c) the page, both ends and the day nets are all taken from one read of every
 * match (`streamPage`); without one, from the keyset reads above.
 */
export async function loadPage(params: Params, request: PageRequest, now: Date): Promise<PageView> {
  const query = parseListQuery(params, now);
  if (query.sort !== DEFAULT_SORT) {
    const data = await loadMonth(query.month, { changedAfterClose: query.changed, gapsOnly: query.gaps });
    return buildMonthPage(data, query.filters, request, query.sort);
  }

  const reads = sharedReads(await createClient());
  return streamPage(reads.supabase, prepare(reads, query), query, params, request, now);
}

/**
 * What the Transakcje page needs of the stream in one go (task 3c): the opening page (`null` in the
 * by-category and amount sorts, which read the whole month) and the search line's count and sum
 * (`null` unless the list is narrowed by a search or a filter, #231). Under a search both come from
 * the same single read of every match — `search_transactions` is evaluated once for the render, not
 * once for the page, once for each end, once for its days and once for the summary. Each equals what `loadPage` (opening) and
 * `loadSearchSummary` return for the same address.
 *
 * `reads`, when given, is the render's shared reads (the page's `loadMonth` asks the same questions
 * of the categories, the accounts, the seen state, the names and the pairs, #114).
 */
export async function loadOpeningScreen(
  params: Params,
  now: Date,
  reads?: SharedReads,
): Promise<{ stream: PageView | null; summary: SearchSummaryView | null }> {
  const query = parseListQuery(params, now);
  const wholeMonth = query.sort !== DEFAULT_SORT;
  // Without a search or a filter (`zmienione` taken as on a closed month, the most it can be), the
  // whole-month sorts read nothing here; whether `zmienione` really counts is known with the scope.
  if (wholeMonth && foldForSearch(query.filters.query) === "" && activeFilterCount(query, true) === 0) {
    return { stream: null, summary: null };
  }

  const shared = reads ?? sharedReads(await createClient());
  const { supabase } = shared;
  const prepared = prepare(shared, query);
  const scope = await prepared.scope;
  if (!scope.narrowed) {
    return {
      stream: wholeMonth ? null : await streamPage(supabase, prepared, query, params, { kind: "opening" }, now),
      summary: null,
    };
  }
  // Narrowed by a search or by filters alike (#231): the count and sum come from one read of every
  // match. A search shares it with the page; filters alone page by keyset and read the matches for
  // the summary beside it.
  const matches = early(collectAll(supabase, scope, prepared.keep));
  const [stream, summary] = await Promise.all([
    wholeMonth ? null : streamPage(supabase, prepared, query, params, { kind: "opening" }, now, matches),
    matches.then(buildSearchSummary),
  ]);
  return { stream, summary };
}

type Prepared = ReturnType<typeof prepare>;

/** The stream's page for the default sort. `matches` is every kept match of a search, read once by
 * a caller that wants it for something else too; absent, a search reads it here. */
async function streamPage(
  supabase: Supabase,
  prepared: Prepared,
  query: ListQuery,
  params: Params,
  request: PageRequest,
  now: Date,
  matches?: Promise<MatchedRow[]>,
): Promise<PageView> {
  const { choices, scope: scopeRead, keep } = prepared;
  const member = prepared.reads.member();
  const scope = await scopeRead;

  // `opening` is `older` from just after its last day: `(day after, nil uuid)` excluded is
  // exactly "dated on or before that day". In one-month mode the month's bounds do the rest.
  const openingCursor = (): Cursor =>
    request.kind === "older"
      ? request.cursor
      : {
          date: scope.month !== null ? scope.month.toExclusive : shiftDay(openingDay(params, now), 1),
          id: NIL_ID,
        };

  if (scope.searching) {
    const all = await (matches ?? collectAll(supabase, scope, keep));
    const placed = placeIn(all, request, openingCursor);
    // What the page is drawn with is asked for beside the page's own read (#114): the matches already
    // say which rows have a comment or a pair, and the cleared ids are asked for every row of the page
    // — the rule narrows them to the new candidates later from the shared answer, without another read.
    const pageIds = placed.page.map((row) => row.id);
    if (placed.page.some((row) => row.comment != null)) prepared.reads.names();
    if (placed.page.some((row) => row.paired)) prepared.reads.partners();
    early(member.then((seen) => (seen.state === null || pageIds.length === 0 ? [] : prepared.reads.cleared(pageIds))));
    // The page's rows are read with their full columns by id; a row that left the visible set
    // since the matches were read is dropped from the page rather than drawn without a record.
    const records = await recordsByIds(supabase, pageIds);
    const page = placed.page.filter((row) => records.has(row.id));
    const first = page[0];
    const last = page.at(-1);
    // Every kept row of each date on the page (AC34), from the same list.
    const sameDays =
      first === undefined || last === undefined
        ? []
        : all.filter((row) => row.resolvedDate >= last.resolvedDate && row.resolvedDate <= first.resolvedDate);
    return finishPage(prepared.reads, choices, member, query, {
      page,
      records,
      sameDays,
      next: placed.next,
      previous: placed.previous,
    });
  }

  // The page's own read, and what decides the cursor of the other end, side by side.
  let page: MatchedRow[];
  let records: Map<string, TransactionRecord>;
  let next: Cursor | null;
  let previous: Cursor | null;
  const full = (direction: Direction, bounds?: Bounds) =>
    reader<TransactionRecord>(supabase, scope, ROW_COLUMNS, direction, bounds);

  if (request.kind === "newer") {
    const start: Edge = { cursor: request.cursor, inclusive: false };
    const [read, below] = await Promise.all([
      collect(full("newer"), start, PAGE_SIZE, keep),
      anyBeyond(supabase, scope, { cursor: request.cursor, inclusive: true }, "older", keep),
    ]);
    // Read oldest first: the page is the `PAGE_SIZE` closest to the cursor, shown newest first.
    page = read.kept.slice(0, PAGE_SIZE).reverse();
    records = read.records;
    const first = page[0];
    previous = read.more && first !== undefined ? { date: first.resolvedDate, id: first.id } : null;
    const last = page.at(-1);
    next = below ? (last !== undefined ? { date: last.resolvedDate, id: last.id } : request.cursor) : null;
  } else if (request.kind === "range") {
    const [top, bottom] = ordered(request.from, request.to);
    const [read, above, below] = await Promise.all([
      collect(full("older", { stop: bottom }), { cursor: top, inclusive: true }, Number.POSITIVE_INFINITY, keep),
      anyBeyond(supabase, scope, { cursor: top, inclusive: false }, "newer", keep),
      anyBeyond(supabase, scope, { cursor: bottom, inclusive: false }, "older", keep),
    ]);
    page = read.kept;
    records = read.records;
    const first = page[0];
    const last = page.at(-1);
    previous = above ? (first !== undefined ? { date: first.resolvedDate, id: first.id } : top) : null;
    next = below ? (last !== undefined ? { date: last.resolvedDate, id: last.id } : bottom) : null;
  } else {
    const cursor = openingCursor();
    const [read, above] = await Promise.all([
      collect(full("older"), { cursor, inclusive: false }, PAGE_SIZE, keep),
      anyBeyond(supabase, scope, { cursor, inclusive: true }, "newer", keep),
    ]);
    page = read.kept.slice(0, PAGE_SIZE);
    records = read.records;
    const last = page.at(-1);
    next = read.more && last !== undefined ? { date: last.resolvedDate, id: last.id } : null;
    const first = page[0];
    previous = above ? (first !== undefined ? { date: first.resolvedDate, id: first.id } : cursor) : null;
  }

  const first = page[0];
  const last = page.at(-1);
  const sameDays =
    first === undefined || last === undefined
      ? []
      : collectAll(supabase, scope, keep, { days: { from: last.resolvedDate, to: first.resolvedDate } });
  return finishPage(prepared.reads, choices, member, query, { page, records, sameDays, next, previous });
}

/** What the rest of a page is made of once its rows are chosen. */
interface Chosen {
  page: MatchedRow[];
  /** A record, with the full columns, for every row of `page`. */
  records: Map<string, TransactionRecord>;
  /** Every matching row of the page's dates; a read in flight is awaited with the others. */
  sameDays: MatchedRow[] | Promise<MatchedRow[]>;
  next: Cursor | null;
  previous: Cursor | null;
}

/** What the page's rows are drawn with (new marks, comments, partners), then the view. */
async function finishPage(
  reads: SharedReads,
  choices: Promise<Choices>,
  member: Promise<SeenMember>,
  query: ListQuery,
  chosen: Chosen,
): Promise<PageView> {
  const { supabase } = reads;
  const { page, records, next, previous } = chosen;
  const pageRecords = page.map((row) => records.get(row.id)!);
  const [{ categories, accounts }, newIds, comments, partnerAccounts, sameDays] = await Promise.all([
    choices,
    member.then((seen) => newIdsOf(supabase, seen, pageRecords, reads.cleared)),
    commentsOf(supabase, pageRecords, reads.names),
    partnerAccountsOf(supabase, pageRecords, reads.partners),
    chosen.sameDays,
  ]);
  const categoryFlags = categoryFlagsMap(categories);
  const data: MonthData = {
    rows: pageRecords.map((record) => toListRow(record, categoryFlags)),
    pendingIds: pageRecords.filter((record) => record.hold_state === "pending").map((record) => record.id),
    newIds,
    comments,
    partnerAccounts,
    budgetMarks: budgetMarksOf(pageRecords),
    categories,
    accounts,
  };
  return buildListPage(data, page, sameDays, query.filters, { next, previous });
}

/** At most this many ids in one `in (…)` read: a uuid is 36 characters and the list rides in the
 * request's URL. Measured on the local stack: 150 ids pass, 200 are refused with „URI too long"
 * (the brief said 200); 100 leaves a margin for a production proxy whose limit is not known. */
const ID_CHUNK = 100;

/** The full records of `ids`, in chunks read in parallel (a range may hold more than a page). */
async function recordsByIds(supabase: Supabase, ids: readonly string[]): Promise<Map<string, TransactionRecord>> {
  const chunks: string[][] = [];
  for (let at = 0; at < ids.length; at += ID_CHUNK) chunks.push(ids.slice(at, at + ID_CHUNK));
  const windows = await Promise.all(
    chunks.map(async (chunk) => {
      const { data, error } = await supabase.from("transactions").select(ROW_COLUMNS).in("id", chunk);
      if (error) throw new Error(`transactions: ${error.message}`);
      return data as unknown as TransactionRecord[];
    }),
  );
  return new Map(windows.flat().map((record) => [record.id, record]));
}

/**
 * Where a request lies in `matches` — every kept match, newest first — as the keyset reads would
 * have found it: the page, and the cursor of each end, which is `null` only when no kept row lies
 * beyond. `opening` is `older` from the cursor `opening()` makes.
 */
function placeIn(
  matches: readonly MatchedRow[],
  request: PageRequest,
  opening: () => Cursor,
): { page: MatchedRow[]; next: Cursor | null; previous: Cursor | null } {
  const key = (row: MatchedRow): Cursor => ({ date: row.resolvedDate, id: row.id });
  // `compareRows(row, c)` is negative when the row is newer than `c`, positive when older.
  const olderThan = (c: Cursor) => matches.filter((row) => compareRows(key(row), c) > 0);
  const hasRow = (test: (row: MatchedRow) => boolean) => matches.some(test);

  if (request.kind === "newer") {
    const c = request.cursor;
    const newer = matches.filter((row) => compareRows(key(row), c) < 0);
    // The page is the `PAGE_SIZE` closest to the cursor, shown newest first.
    const page = newer.slice(-PAGE_SIZE);
    const first = page[0];
    const last = page.at(-1);
    const below = hasRow((row) => compareRows(key(row), c) >= 0);
    return {
      page,
      previous: newer.length > PAGE_SIZE && first !== undefined ? key(first) : null,
      next: below ? (last !== undefined ? key(last) : c) : null,
    };
  }
  if (request.kind === "range") {
    const [top, bottom] = ordered(request.from, request.to);
    const page = matches.filter((row) => compareRows(key(row), top) >= 0 && compareRows(key(row), bottom) <= 0);
    const first = page[0];
    const last = page.at(-1);
    const above = hasRow((row) => compareRows(key(row), top) < 0);
    const below = hasRow((row) => compareRows(key(row), bottom) > 0);
    return {
      page,
      previous: above ? (first !== undefined ? key(first) : top) : null,
      next: below ? (last !== undefined ? key(last) : bottom) : null,
    };
  }
  const c = request.kind === "older" ? request.cursor : opening();
  const older = olderThan(c);
  const page = older.slice(0, PAGE_SIZE);
  const first = page[0];
  const last = page.at(-1);
  const above = hasRow((row) => compareRows(key(row), c) <= 0);
  return {
    page,
    next: older.length > PAGE_SIZE && last !== undefined ? key(last) : null,
    previous: above ? (first !== undefined ? key(first) : c) : null,
  };
}

/** `[newer, older]` of two cursors, in list order. */
function ordered(a: Cursor, b: Cursor): [Cursor, Cursor] {
  return compareRows(a, b) <= 0 ? [a, b] : [b, a];
}

/**
 * The line above a narrowed list: its count and sum (spec §4.8, AC24, AC26; #231), or `null` when the
 * address has neither a search nor a filter: over every match under the filters — the whole history,
 * or the month in one-month mode — and per month. Read (through `search_transactions` under a
 * search) with only the columns a rule reads (`SLIM_COLUMNS`), in windows, then `applyFilters` with the real query, so it counts what the list shows and not
 * SQL's superset.
 */
export async function loadSearchSummary(params: Params, now: Date): Promise<SearchSummaryView | null> {
  const query = parseListQuery(params, now);
  const reads = sharedReads(await createClient());
  const { scope, keep } = prepare(reads, query);
  const resolved = await scope;
  if (!resolved.narrowed) return null;
  return buildSearchSummary(await collectAll(reads.supabase, resolved, keep));
}

/**
 * „Wszystkie bez kategorii" (spec §4.9, AC31, AC33): the ids of every uncategorised row the list
 * shows under its filters — across the stream, or the one month in one-month mode — newest first,
 * and the months they are in, newest first. The screen's own filters with „Bez kategorii" on, so
 * it selects exactly the rows that filter would list (`isUncategorised`).
 */
export async function loadUncategorised(
  params: Params,
  now: Date,
): Promise<{ ids: string[]; months: string[] }> {
  const query = parseListQuery(params, now);
  const reads = sharedReads(await createClient());
  const filters: ListFilters = { ...query.filters, uncategorised: true };
  const choices = reads.choices();
  const resolved = await resolveScope(reads, query);
  const scope = { ...resolved.scope, filters };
  const keep = Promise.all([choices, resolved.only]).then(([{ categories }, only]) =>
    keeper(only, categoryFlagsMap(categories), filters),
  );
  const rows = await collectAll(reads.supabase, scope, keep);
  const months = [...new Set(rows.map((row) => row.resolvedDate.slice(0, 7)))].sort().reverse();
  return { ids: rows.map((row) => row.id), months };
}

/**
 * „Zaznacz wszystkie" (package 6, AC9): the ids of every row the list shows under its search and
 * filters — across the stream, or the one month in one-month mode — newest first, and the months
 * they are in, newest first. The same read as `loadSearchSummary` (`prepare` with the screen's own
 * query, `collectAll`, `applyFilters` through `keep`), so under a search it selects exactly the rows
 * the search line counts; under filters alone, exactly the rows the filtered list would page in.
 */
export async function loadMatching(params: Params, now: Date): Promise<{ ids: string[]; months: string[] }> {
  const query = parseListQuery(params, now);
  const reads = sharedReads(await createClient());
  const { scope, keep } = prepare(reads, query);
  const rows = await collectAll(reads.supabase, await scope, keep);
  const months = [...new Set(rows.map((row) => row.resolvedDate.slice(0, 7)))].sort().reverse();
  return { ids: rows.map((row) => row.id), months };
}
