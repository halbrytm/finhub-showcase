import { formatAmountInput } from "@shared/cash/entry.ts";
import { computeTotals, dayNet, isMixedCurrencies } from "@shared/month/net.ts";
import { formatNet, formatTransactionAmount, type Direction } from "@shared/money.ts";
import { transactionCount } from "@shared/plural.ts";
import {
  applyFilters,
  countUncategorised,
  selectedCategories,
  type ListFilters,
  type ListRow,
  type MatchedRow,
} from "@shared/transactions/filter.ts";
import { groupByCategory } from "@shared/transactions/group.ts";
import { expandSplits, type PartRow } from "@shared/transactions/split.ts";
import { sumOfResult, type ResultNet } from "@shared/transactions/sums.ts";
import {
  encodeCursor,
  pageAfter,
  PAGE_SIZE,
  type Cursor,
} from "@shared/transactions/keyset.ts";
import type { RowPatch } from "./outcome";
import { partCommentOf, splitViewOf, type SplitView } from "./split-view";
import type { CommentView } from "@/lib/comments/view";
import type { ColorGroup } from "@/components/category-drawer/colours";
import type { AccountChoice, CategoryChoice, MonthData } from "./data";
import type { BudgetMarks } from "./budget-marks";
import type { AccountColour } from "./accounts";
import type { PageRequest } from "./cursor";
import { DEFAULT_SORT, type ListSort } from "./query";
import { cursorRow, ordersByAmount, rowComparator, type AmountCursor, type OrderedRow } from "./row-order";

// The step from the rows the server holds to what the screen draws. Everything a client
// component receives is here, already a string or a number: money is formatted on the server by
// the same `_shared/money.ts` the tests read, and no client code does arithmetic on amounts.

/** The currency the totals and day nets are drawn in. Every account the sync fills is PLN
 * (Orbita shared only its PLN account, 2026-09-29) and a cash entry is PLN by definition (spec
 * §4.6). Rows are always drawn in their own currency; only a sum needs this one. A sum over rows
 * that are not all in it is not given (see `UNAVAILABLE`): the spec has no rule for one. */
export const BASE_CURRENCY = "PLN";

/** What stands in place of a figure that would have mixed currencies: the totals card's two
 * numbers and a day header's net. The list still shows every row, each in its own currency. */
export const UNAVAILABLE = "\u2014";

/** What the day header says when the day holds only rows excluded from settlements (AC14). */
export const OUTSIDE_SETTLEMENTS = "poza wydatkami";

/** The line under a pending hold's amount on its details (job 5, §4.2, AC13). */
export const PENDING_NOTE = "Oczekuje — kwota może się jeszcze zmienić";

/** What the cash sheet needs to open on a cash entry that is being edited (§4.6). Everything is
 * already text, as the sheet's fields hold it: no client code does arithmetic on an amount. */
export interface CashView {
  /** `DBIT` is Wydatek, `CRDT` is Wpływ. */
  direction: Direction;
  /** The amount as the Kwota field shows it: `48,00`. */
  amountInput: string;
  /** The category now. A stored cash entry always has one (the shape check, §6.1); the type
   * follows the column. */
  categoryId: string | null;
  /** Opis, or `null` when the entry has none. */
  note: string | null;
}

export interface RowView {
  id: string;
  /** `YYYY-MM-DD`; the client groups by it. */
  resolvedDate: string;
  title: string;
  /** The bank's description, when it says something the title does not. */
  description: string | null;
  /** `null` is an uncategorised row. */
  categoryName: string | null;
  /** The colour group of `categoryName`'s category (AC44); `null` exactly when `categoryName` is. */
  colorGroup: ColorGroup | null;
  accountName: string;
  accountColour: AccountColour;
  /** The other side's account name when the row is one side of an own-transfer pair (sosna spec
   * AC31): the list draws „↔ {name}" under the title. `null` for an unpaired row. */
  pairedWith: string | null;
  /** The row counts in no total because of its category (`categories.counts_in_totals = false`,
   * #145 W2: „Wypłata gotówki”) or because it is switched to „Ignoruj w rozliczeniach”
   * (`excluded_from_totals`, audit F8; plain rows only): the list says „nie liczy się do sum”
   * beside the account name, the words the details screen uses for a pair. For a split transaction
   * drawn whole, only when every part's category is such; for a part, that part's. Absent or
   * `false` otherwise. */
  outsideTotals?: boolean;
  /** #204: what the budget says about the row — the pinned item's line above the comment line and
   * the one-off icon after the account. Absent when no piece of the row is pinned or flagged (so a
   * row without them serialises as before); also absent where the screen did not read them. */
  budgetMarks?: BudgetMarks;
  /** Signed by the row's direction: `−86,40 zł` / `+120,00 zł`. */
  amount: string;
  /** A card hold that is still pending (job 5, §4.2): its amount is drawn in secondary ink with an
   * hourglass, and no label. */
  pending: boolean;
  /** New to the signed-in member (job 2, §4.2): the slate highlight and dot. */
  isNew: boolean;
  /** The row's one shared comment (job 2, §4.2), or `null` for none. */
  comment: CommentView | null;
  /** The text of the comment of the part this split row is listed under (`listedUnder`), when that part has
   * one (CZĘŚCI spec §4.6, AC78): the row's comment line shows it instead of the whole comment. Set only
   * then; absent on every other row, and always on a list under no category (AC68), so those serialise as
   * before. `comment` stays the whole comment, which the comment drawer edits. */
  partComment?: string;
  /** Set exactly on a cash entry (§4.6); the cash sheet is opened from it. `null` on a bank row. */
  cash: CashView | null;
  /** Set exactly on a split transaction (split spec §4 "Lists (P7)"): every part, so the row draws
   * the badges of its two largest, or of the one it is listed under. `null` on a plain one. */
  split: SplitView | null;
  /** The category the row is listed under: the category filter's, or its group's in „po
   * kategorii". There `amount` is that category's part and the row says „z <whole amount>"
   * beneath it (AC19). `null` in a list under no category (the chronological list without a
   * category filter, Home, the bulk drawer's list), where `amount` is the whole. */
  listedUnder: string | null;
  /** The categories of a category filter of two or more that matched two or more parts of this split
   * row (`MatchedRow.matchedParts`), whose sum `amount` is (#176): what the client needs to keep the
   * sum when it recomputes `amount` from a new split (`withSplit`). Set only then; absent on every
   * other row, so those serialise as before. */
  matchedUnder?: string[];
  /** The unsigned amount the row is listed by, in minor units of its own currency (`MatchedRow`'s: the
   * sum of the matching parts under a category filter). Set only on the pages of the two amount
   * sorts, whose order the client must be able to reproduce (`rowComparator`); absent elsewhere, so
   * the rows of every other list serialise as before. */
  amountMinor?: number;
  /** The row is switched to „Ignoruj w rozliczeniach” (`transactions.excluded_from_totals`): what
   * `isUncategorised` reads of it besides the category (#210). Only when set, so every other row
   * serialises as before. */
  excludedFromTotals?: true;
  /** The row is one side of an own-transfer pair: the other input of `isUncategorised` (#210). Only
   * when set. */
  paired?: true;
  /** The three stored facts the usage events bucket (#229, `@shared/usage/transaction-context.ts`):
   * direction, the whole transaction's unsigned amount in minor units, and its currency. They are on the
   * row already read; nothing is sent from here except as a bucket. */
  txFacts?: { direction: Direction; amountMinor: number; currency: string };
}

export interface DayNetView {
  /** The figure, or "poza wydatkami". */
  text: string;
  /** True for "poza wydatkami". */
  outside: boolean;
}

/** One page of a month's list as `buildPage` has always drawn it. */
export interface PageRows {
  rows: RowView[];
  /** For each date present in `rows`: the net of that day's rows in the *whole* filtered month,
   * not only of the rows on this page (AC14). */
  dayNets: Record<string, DayNetView>;
  /** The cursor for the next page, or `null` at the end. */
  next: string | null;
}

/** One page of the list (transaction list spec §4.2, task 3a): the rows, newest first, and what the
 * client needs to page on in either direction and to draw the rows' server state. */
export interface PageView extends PageRows {
  /** For each date present in `rows`: the net of **every** row of that day the list shows under its
   * search and filters, not only of the rows on this page (AC34). */
  dayNets: Record<string, DayNetView>;
  /** The cursor to ask for older rows with (`po`), or `null` when no older row matches. */
  next: string | null;
  /** The cursor to ask for newer rows with (`przed`), or `null` when no newer row matches. */
  previous: string | null;
  /** The server's state of each row on this page, by transaction id (`buildCategoryState`): the
   * client merges these, so the rows it holds show the server's categories after a refresh. */
  state: Record<string, ServerRowState>;
}

/** A count and a net, as the search line and a month header while searching draw them (spec
 * §4.8, AC24, AC26). */
export interface ResultSumView {
  /** The transactions listed: a split one counts once, excluded ones count. */
  count: number;
  /** The net in grosze, or `mixed-currencies` when a counted row is not in `BASE_CURRENCY`. */
  net: ResultNet;
  /** `−1 234,50 zł`, or `—` when `net` is mixed. */
  text: string;
}

/** The search's count and sum over every match under the filters — the whole history, or the one
 * month in one-month mode — and the same for each month that has a match, newest month first. */
export interface SearchSummaryView {
  total: ResultSumView;
  /** By month key (`YYYY-MM`); a month without a match is absent. */
  months: Record<string, ResultSumView>;
}

export interface SummaryView {
  /** `−4 753,00 zł`, or `—` when `totalsAvailable` is false. */
  expenses: string;
  /** `+12 400,00 zł`, or `—` when `totalsAvailable` is false. */
  income: string;
  /** False when the listed rows that count are not all in one currency, so the two figures above
   * are `—` and the card says why. */
  totalsAvailable: boolean;
  /** The number on "Bez kategorii · N": the month's, before any search or filter. */
  uncategorisedCount: number;
  /** Rows in the month before any search or filter: tells an empty month from an empty search. */
  monthRowCount: number;
  /** Rows after search and filters. */
  listedRowCount: number;
}

/** The title of a row: the merchant, or, when the bank gave none, what the bank wrote. */
const UNTITLED = "Bez opisu";

/** A cash entry's account name (§4.6, AC29), and its title when it has no Opis (§6.1). */
export const CASH_NAME = "Gotówka";

/** The one rule for a row's title: the trimmed merchant, else the trimmed description, else the cash
 * or untitled fallback. The list draws it, and „Nowa pozycja z tej transakcji” (#206) starts from it. */
export function rowTitle(merchantDisplay: string | null, descriptionRaw: string | null, isCash: boolean): string {
  return merchantDisplay?.trim() || descriptionRaw?.trim() || (isCash ? CASH_NAME : UNTITLED);
}

export function buildSummary(data: MonthData, filters: ListFilters): SummaryView {
  const listed = applyFilters(data.rows, filters);
  // Each part of a split transaction in its own category (split spec AC18, AC19); the counts below
  // stay over transactions (AC22).
  const totals = computeTotals(expandSplits(listed), BASE_CURRENCY);
  const available = !isMixedCurrencies(totals);
  return {
    expenses: available ? formatNet(totals.expensesMinor, BASE_CURRENCY) : UNAVAILABLE,
    income: available ? formatNet(totals.incomeMinor, BASE_CURRENCY) : UNAVAILABLE,
    totalsAvailable: available,
    uncategorisedCount: countUncategorised(data.rows),
    monthRowCount: data.rows.length,
    listedRowCount: listed.length,
  };
}

/** The step from a stored row to what a row draws. One mapping for both views, so a row looks the
 * same in a day and in a category group. */
function rowMapper(data: MonthData, byCategory: boolean = false): (row: PartRow) => RowView {
  const category = new Map<string, CategoryChoice>(data.categories.map((entry) => [entry.id, entry]));
  const account = new Map<string, AccountChoice>(data.accounts.map((entry) => [entry.id, entry]));
  const pending = new Set(data.pendingIds);
  const fresh = new Set(data.newIds);
  const comments = data.comments ?? {};
  const partners = data.partnerAccounts ?? {};
  const budgetMarks = data.budgetMarks ?? {};

  return (row) => {
    const merchant = row.merchantDisplay?.trim() || null;
    const description = row.descriptionRaw?.trim() || null;
    // A row with no account is a cash entry (§6.1), not an account the list failed to find.
    const isCash = row.accountId === null;
    const known = row.accountId === null ? undefined : account.get(row.accountId);
    const categorised = row.categoryId === null ? undefined : category.get(row.categoryId);
    // A row of a category filter or group is listed under its own category: the part's comment, if it has one.
    const partComment = byCategory ? partCommentOf(row, row.categoryId) : null;
    return {
      id: row.id,
      resolvedDate: row.resolvedDate,
      title: rowTitle(row.merchantDisplay, row.descriptionRaw, isCash),
      description: description !== null && description !== merchant ? description : null,
      categoryName: categorised?.name ?? null,
      colorGroup: categorised?.colorGroup ?? null,
      accountName: isCash ? CASH_NAME : (known?.name ?? "Nieznane konto"),
      accountColour: isCash ? "manual" : (known?.colour ?? "unknown"),
      pairedWith: pairedWithOf(row, partners, account),
      // Only when set, so a row that counts draws (and serialises) exactly as before #145.
      ...(outsideTotalsOf(row) ? { outsideTotals: true } : {}),
      // Only when the row has any (#204), for the same reason.
      ...(budgetMarks[row.id] !== undefined ? { budgetMarks: budgetMarks[row.id] } : {}),
      // What the client's „Wszystkie bez kategorii” needs to ask `isUncategorised` (#210), only when set.
      ...(row.excludedFromTotals ? { excludedFromTotals: true as const } : {}),
      ...(row.paired === true ? { paired: true as const } : {}),
      amount: formatTransactionAmount(row.direction, row.amountMinor, row.currency),
      txFacts: { direction: row.direction, amountMinor: row.split?.wholeAmountMinor ?? row.amountMinor, currency: row.currency },
      pending: pending.has(row.id),
      isNew: fresh.has(row.id),
      comment: comments[row.id] ?? null,
      ...(partComment !== null ? { partComment } : {}),
      cash: isCash
        ? {
            direction: row.direction,
            // The cash sheet edits the transaction, never a part of it: the whole amount.
            amountInput: formatAmountInput(row.split?.wholeAmountMinor ?? row.amountMinor),
            // The transaction's own category (the remainder), never a part's.
            categoryId: row.split?.remainderCategoryId ?? row.categoryId,
            note: merchant,
          }
        : null,
      split: splitViewOf(row, (id) => category.get(id)),
      // A row of a category filter or a group is listed under its own category: for a part, the
      // part's; for a plain transaction, the one it has. The uncategorised group has none.
      listedUnder: byCategory ? row.categoryId : null,
      // Only on the one row the filter made of several selected parts (#176), for the same reason.
      ...(row.matchedParts !== undefined && row.matchedParts.length > 1
        ? { matchedUnder: row.matchedParts.map((part) => part.categoryId) }
        : {}),
    };
  };
}

/** #145 W2: the row as drawn counts in no total because of its category (audit F8: or, a plain row,
 * because it is switched to „Ignoruj w rozliczeniach”). A part (`split` set) or a
 * plain transaction: its own category's flag. A split transaction drawn whole, or several of its
 * parts drawn as one row: every part's — one counting part makes the row count. */
function outsideTotalsOf(row: PartRow): boolean {
  // Several selected parts of one split drawn as one row (`matchedParts`): only when every one of
  // them counts in no total.
  if (row.matchedParts !== undefined && row.matchedParts.length > 0) {
    return row.matchedParts.every((part) => part.categoryOutsideTotals === true);
  }
  // Audit F8: a plain row switched to „Ignoruj w rozliczeniach” is outside every total as a
  // „Wypłata gotówki” row is, so it says the same. A split row keeps its own rule below.
  const isSplitRow = row.split !== undefined || (row.extraParts?.length ?? 0) > 0;
  if (!isSplitRow && row.excludedFromTotals === true) return true;
  if (row.categoryOutsideTotals !== true) return false;
  if (row.split !== undefined) return true;
  return (row.extraParts ?? []).every((part) => part.categoryOutsideTotals === true);
}

function pairedWithOf(
  row: ListRow,
  partners: Record<string, string>,
  accounts: ReadonlyMap<string, AccountChoice>,
): string | null {
  if (!row.paired) return null;
  const partner = partners[row.id];
  if (partner === undefined) return null;
  return accounts.get(partner)?.name ?? "Nieznane konto";
}

/** Rows drawn as the lists draw them, for a screen that has its own selection of rows (Home). */
export function buildRows(data: MonthData, rows: readonly ListRow[]): RowView[] {
  return rows.map(rowMapper(data));
}

/** The net of one day's rows as a day header draws it. A split transaction nets as its parts
 * (`expandSplits`): the same sum, except that a part whose category counts in no total (#145) is
 * left out as it is from the totals. */
export function dayNetOf(rows: readonly ListRow[]): DayNetView {
  return dayNetView(dayNet(expandSplits(rows), BASE_CURRENCY));
}

/** One page of the filtered month, after `cursor` (from the top when `null`). */
export function buildPage(data: MonthData, filters: ListFilters, cursor: Cursor | null): PageRows {
  const listed = applyFilters(data.rows, filters);
  const page = pageAfter(listed, cursor);

  // Under a category filter every row is listed under that category: its part's amount (AC19).
  const rows = page.rows.map(rowMapper(data, selectedCategories(filters).size > 0));

  const dayNets: Record<string, DayNetView> = {};
  for (const date of new Set(page.rows.map((row) => row.resolvedDate))) {
    const result = dayNet(
      expandSplits(listed.filter((row) => row.resolvedDate === date)),
      BASE_CURRENCY,
    );
    dayNets[date] = dayNetView(result);
  }

  return { rows, dayNets, next: page.next ? encodeCursor(page.next) : null };
}

/** The ordering key of a row, which is also its cursor. */
function keyOf(row: { resolvedDate: string; id: string }): Cursor {
  return { date: row.resolvedDate, id: row.id };
}

/**
 * One page of the list (task 3a) from rows the server has already read and filtered:
 *  - `data`: what rows are drawn with — the categories, the accounts, and, for the page's
 *    transactions as stored (before a category filter cuts a split into its parts), `rows`,
 *    `pendingIds`, `newIds`, `comments` and `partnerAccounts`;
 *  - `page`: the page's rows as `applyFilters` returned them, newest first;
 *  - `sameDays`: every row the list shows (under the same search and filters) on the dates of
 *    `page` — more may be given, they are ignored — so a day's net counts the day's rows that are on
 *    no page yet (AC34);
 *  - `ends`: the older and newer cursors, `null` at an end of the list.
 * Each day net is `dayNet` over that day's rows, as `buildPage` gives it.
 */
export function buildListPage(
  data: MonthData,
  page: readonly MatchedRow[],
  sameDays: readonly MatchedRow[],
  filters: ListFilters,
  ends: { next: Cursor | null; previous: Cursor | null },
  withAmount: boolean = false,
): PageView {
  // Under a category filter every row is listed under that category: its part's amount (AC19).
  const mapRow = rowMapper(data, selectedCategories(filters).size > 0);
  const rows = page.map((row) => (withAmount ? { ...mapRow(row), amountMinor: row.amountMinor } : mapRow(row)));

  const dates = new Set(page.map((row) => row.resolvedDate));
  const byDate = new Map<string, MatchedRow[]>();
  for (const row of sameDays) {
    if (!dates.has(row.resolvedDate)) continue;
    const day = byDate.get(row.resolvedDate);
    if (day === undefined) byDate.set(row.resolvedDate, [row]);
    else day.push(row);
  }
  const dayNets: Record<string, DayNetView> = {};
  for (const date of dates) dayNets[date] = dayNetView(dayNet(expandSplits(byDate.get(date) ?? []), BASE_CURRENCY));

  const onPage = new Set(page.map((row) => row.id));
  return {
    rows,
    dayNets,
    next: ends.next === null ? null : encodeCursor(ends.next),
    previous: ends.previous === null ? null : encodeCursor(ends.previous),
    state: buildCategoryState({ ...data, rows: data.rows.filter((row) => onPage.has(row.id)) }),
  };
}

/**
 * A page of one month read whole (`loadMonth`), for the sorts that keep reading the whole month
 * (by category, by amount; spec §4.3, §4.6): the same request forms as the stream, answered over the
 * month's filtered rows in list order. `older` and `opening` give exactly `buildPage`'s rows, nets
 * and `next`; `newer` gives the `PAGE_SIZE` rows closest above the cursor; `range` every row between
 * the two cursors, both inclusive. The day nets are over the whole filtered month (AC14).
 */
export function buildMonthPage(
  data: MonthData,
  filters: ListFilters,
  request: PageRequest,
  sort: ListSort = DEFAULT_SORT,
): PageView {
  const matched = applyFilters(data.rows, filters);
  // The two amount sorts (AC21) order by the row's unsigned amount; a cursor still names a row by
  // (date, id), and stands where that row stands in the order (`cursorRow`). The month's rows the
  // filters dropped are looked up too, so a cursor on a row that is no longer listed still lands.
  const compare = rowComparator(sort);
  const listed = [...matched].sort(compare);
  const known = [...matched, ...data.rows];
  const standing = (cursor: AmountCursor) => cursorRow(sort, cursor, known);
  const before = (row: MatchedRow, at: OrderedRow) => compare(row, at) < 0;
  const after = (row: MatchedRow, at: OrderedRow) => compare(row, at) > 0;

  let page: MatchedRow[];
  let next: Cursor | null;
  let previous: Cursor | null;
  switch (request.kind) {
    case "opening":
    case "older": {
      const cursor = request.kind === "older" ? request.cursor : null;
      const at = cursor === null ? null : standing(cursor);
      const rest = at === null ? listed : listed.filter((row) => after(row, at));
      page = rest.slice(0, PAGE_SIZE);
      next = rest.length > PAGE_SIZE ? keyOf(page.at(-1)!) : null;
      previous =
        cursor !== null && at !== null && listed.some((row) => !after(row, at))
          ? page[0] !== undefined
            ? keyOf(page[0])
            : cursor
          : null;
      break;
    }
    case "newer": {
      const { cursor } = request;
      const at = standing(cursor);
      const above = listed.filter((row) => before(row, at));
      page = above.slice(-PAGE_SIZE);
      previous = above.length > PAGE_SIZE ? keyOf(page[0]!) : null;
      const last = page.at(-1);
      next = listed.some((row) => !before(row, at)) ? (last !== undefined ? keyOf(last) : cursor) : null;
      break;
    }
    case "range": {
      const first = standing(request.from);
      const second = standing(request.to);
      const [top, bottom] =
        compare(first, second) <= 0
          ? [{ cursor: request.from, at: first }, { cursor: request.to, at: second }]
          : [{ cursor: request.to, at: second }, { cursor: request.from, at: first }];
      page = listed.filter((row) => !before(row, top.at) && !after(row, bottom.at));
      const head = page[0];
      const tail = page.at(-1);
      previous = listed.some((row) => before(row, top.at))
        ? head !== undefined
          ? keyOf(head)
          : top.cursor
        : null;
      next = listed.some((row) => after(row, bottom.at))
        ? tail !== undefined
          ? keyOf(tail)
          : bottom.cursor
        : null;
      break;
    }
  }
  return buildListPage(data, page, listed, filters, { next, previous }, ordersByAmount(sort));
}

/** `{count, net}` of `rows` as the search line draws it (spec §4.8; `sumOfResult`). The count is of
 * transactions; the net is of their parts (`expandSplits`), so a part whose category counts in no
 * total (#145) is left out of it as it is from the totals. */
function resultSumView(rows: readonly MatchedRow[]): ResultSumView {
  const { net } = sumOfResult(expandSplits(rows), BASE_CURRENCY);
  const count = rows.length;
  return { count, net, text: net.kind === "net" ? formatNet(net.netMinor, BASE_CURRENCY) : UNAVAILABLE };
}

/** The search summary (AC24, AC26) over every row the list shows: `listed` is `applyFilters`' output
 * with the real query, over every match the database returned. */
export function buildSearchSummary(listed: readonly MatchedRow[]): SearchSummaryView {
  const byMonth = new Map<string, MatchedRow[]>();
  for (const row of listed) {
    const month = row.resolvedDate.slice(0, 7);
    const rows = byMonth.get(month);
    if (rows === undefined) byMonth.set(month, [row]);
    else rows.push(row);
  }
  const months: Record<string, ResultSumView> = {};
  for (const month of [...byMonth.keys()].sort().reverse()) months[month] = resultSumView(byMonth.get(month)!);
  return { total: resultSumView(listed), months };
}

/** The net of every day of the filtered month, for each date that has a row: what a day header
 * must say now, whichever pages the list has loaded. Same figures as `buildPage` gives per page. */
export function buildDayNets(data: MonthData, filters: ListFilters): Record<string, DayNetView> {
  const byDate = new Map<string, ListRow[]>();
  for (const row of applyFilters(data.rows, filters)) {
    const day = byDate.get(row.resolvedDate);
    if (day === undefined) byDate.set(row.resolvedDate, [row]);
    else day.push(row);
  }
  const nets: Record<string, DayNetView> = {};
  for (const [date, rows] of byDate) nets[date] = dayNetView(dayNet(expandSplits(rows), BASE_CURRENCY));
  return nets;
}

/** A row's category as the server holds it, and whether the row is still new to this member: both
 * change by a pick (which clears "new" for the picker), and the list's held rows know neither. */
export interface ServerRowState extends RowPatch {
  isNew: boolean;
  /** The parts the server holds for the row: the split, or `null` when it is plain. Always given
   * here (a patch may omit it), so a fresh render replaces what a held row says (split AC32). */
  split: SplitView | null;
  /** The budget marks the server holds for the row (#204): `null` for none. Given only when the
   * screen read them (`MonthData.budgetMarks`); absent, the held row keeps the marks it had. */
  budgetMarks?: BudgetMarks | null;
}

/** What the server holds as the category and the parts of every row of the month (before search and
 * filters), by transaction id, in the shape of a pick's patch. The provider draws a row with it once
 * no patch of the member's own stands in: this is how a list that is already open shows the badges
 * of a split saved on Podziel without a reload (split AC32). */
export function buildCategoryState(data: MonthData): Record<string, ServerRowState> {
  const category = new Map<string, CategoryChoice>(data.categories.map((entry) => [entry.id, entry]));
  const fresh = new Set(data.newIds);
  const state: Record<string, ServerRowState> = {};
  for (const row of data.rows) {
    const known = row.categoryId === null ? undefined : category.get(row.categoryId);
    state[row.id] = {
      transactionId: row.id,
      categoryId: row.categoryId,
      categoryName: known?.name ?? null,
      colorGroup: known?.colorGroup ?? null,
      isNew: fresh.has(row.id),
      split: splitViewOf(row, (id) => category.get(id)),
      // A pin removed elsewhere must clear a held row's line: `null` says "none", not "unread".
      ...(data.budgetMarks !== undefined ? { budgetMarks: data.budgetMarks[row.id] ?? null } : {}),
    };
  }
  return state;
}

/** The rows of `ids`, drawn as the list draws them and in the list's order (newest first), for the
 * bulk drawer's list of what is selected (§4.5). An id that is not a row of the month is absent;
 * the caller compares counts. */
export function buildRowsById(data: MonthData, ids: ReadonlySet<string>): RowView[] {
  return data.rows.filter((row) => ids.has(row.id)).map(rowMapper(data));
}

export interface CategoryGroupView {
  /** A React key: the category's id, or `uncategorised`. */
  key: string;
  name: string;
  /** The group's net, in the same three forms as a day header's: a figure, "poza wydatkami" when
   * none of its rows counts, or `—` when a counted row is not in `BASE_CURRENCY`. */
  net: DayNetView;
  /** "3 transakcje": the rows that count, in Polish plural form. Every group has one, "0
   * transakcji" included, when none counts (the net then says "poza wydatkami"); rows excluded
   * from settlements are not counted (§6.5). */
  count: string;
  /** Every row of the group, newest first, excluded ones included. */
  rows: RowView[];
}

/** The whole filtered month, grouped by category (AC15). Not paged: §6.6, the by-category view
 * loads the whole selected month at once. Search and filters narrow the groups exactly as they
 * narrow the day list (AC13). */
export function buildCategoryGroups(data: MonthData, filters: ListFilters): CategoryGroupView[] {
  const listed = applyFilters(data.rows, filters);
  const names = new Map(data.categories.map((category) => [category.id, category.name]));
  // Every group is a category: a row there is that category's part.
  const toView = rowMapper(data, true);
  return groupByCategory(listed, BASE_CURRENCY, (id) => names.get(id)).map((group) => ({
    key: group.categoryId ?? group.kind,
    name: group.name,
    net: dayNetView(group.net),
    count: transactionCount(group.count),
    rows: group.rows.map(toView),
  }));
}

/**
 * A short string that changes exactly when one of the month's cash entries is added, removed or
 * edited in what the list draws: its date, amount, direction or Opis. Not its category: a pick
 * changes that through a patch (`provider.tsx`), and a pick must not start the list over.
 *
 * The chronological list keeps its rows in client state, so the server's `refresh()` after a cash
 * write does not redraw it. The page keys the list by this, so that a write remounts it with the
 * rows the same response carries; a write by the other member does the same on the next render.
 * 32-bit FNV-1a over the entries, with their count in front: a collision would leave the list as
 * it was, which the next reload corrects.
 */
export function cashRevision(rows: readonly ListRow[]): string {
  const entries = rows.filter((row) => row.accountId === null);
  let hash = 0x811c9dc5;
  for (const row of entries) {
    const text = [row.id, row.resolvedDate, row.direction, row.amountMinor, row.merchantDisplay ?? ""].join("|");
    for (let index = 0; index < text.length; index += 1) {
      hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193);
    }
  }
  return `${entries.length}.${(hash >>> 0).toString(36)}`;
}

/** `cashRevision` over rows as drawn (a page of the stream): the same signal from what a drawn cash
 * row carries — its id, date, direction, whole amount and Opis. */
export function cashRevisionOfRows(rows: readonly RowView[]): string {
  const entries = rows.filter((row) => row.cash !== null);
  let hash = 0x811c9dc5;
  for (const row of entries) {
    const cash = row.cash!;
    const text = [row.id, row.resolvedDate, cash.direction, cash.amountInput, cash.note ?? ""].join("|");
    for (let index = 0; index < text.length; index += 1) {
      hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193);
    }
  }
  return `${entries.length}.${(hash >>> 0).toString(36)}`;
}

function dayNetView(result: ReturnType<typeof dayNet>): DayNetView {
  switch (result.kind) {
    case "net":
      return { text: formatNet(result.netMinor, BASE_CURRENCY), outside: false };
    case "outside-settlements":
      return { text: OUTSIDE_SETTLEMENTS, outside: true };
    case "mixed-currencies":
      return { text: UNAVAILABLE, outside: false };
  }
}
