/**
 * Search and filters of Transakcje (step 1.4 of
 * .ai/specs/2026-09-29-job1-close-the-month.md, §4.3, AC10, AC11, AC12): pure
 * functions over a month's rows, run on the rows the server has fetched and not
 * in SQL, so no extension and no migration is needed for "ignoring case and
 * Polish diacritics".
 *
 * Dependency-free with no I/O (AGENTS.md, "Domain logic goes in
 * supabase/functions/_shared/").
 */

import { isExcludedFromSettlements, isOutsideTotals, type NetRow } from "../month/net.ts";
import { expandSplit, type PartRow } from "./split.ts";

/** One extra part of a split transaction (`transaction_split_parts`, spec
 * .ai/specs/2026-10-08-split-transaction.md §4, §6): a category and an amount in grosze, > 0. The
 * remainder is not one: it is the row's own category and amount minus the extra parts
 * (`split.ts`). */
export interface SplitPart {
  categoryId: string;
  amountMinor: number;
  /** The part's own category has `categories.counts_in_totals = false` (#145: „Wypłata gotówki”):
   * this part counts in no total, whatever the remainder's category does. Absent or `false` when it
   * counts. Set by the loaders on an extra part (`toListRow`); `split.ts` gives it to the expanded
   * part as `categoryOutsideTotals`. Never set on the parts `splitParts` returns (display order). */
  categoryOutsideTotals?: boolean;
}

/** One line of the list: what netting reads, plus what the row shows and what
 * search and the filters read. */
export interface ListRow extends NetRow {
  id: string;
  /** `transactions.account_id`; `null` is a cash entry, which has no bank account (§6.1). */
  accountId: string | null;
  /** `transactions.transaction_date_resolved`, `YYYY-MM-DD`: the date every
   * month and day is decided by (AC9), never a bank field. */
  resolvedDate: string;
  /** `transactions.merchant_display`: the row's title. */
  merchantDisplay: string | null;
  /** `transactions.description_raw`: what the bank wrote. */
  descriptionRaw: string | null;
  /** The transaction's extra parts, in no order; empty for a plain transaction. Every producer
   * sets it; it is optional only so a row written before splits existed still reads as plain,
   * as `paired` does. Figures read the parts through `split.ts`, never from here. */
  extraParts?: readonly SplitPart[];
  /** `transaction_comments.body`: the row's comment text; `null` or absent for none. Search reads
   * it (transaction list spec §4.8) and "Z komentarzem" asks whether it is non-blank (§4.5). */
  comment?: string | null;
  /** Part comments for search and "Z komentarzem"; separate from the whole comment shown on an
   * ungrouped list row (CZĘŚCI spec §7, AC64, AC65, AC68). NULL identifies the remainder. */
  partComments?: { part: string | null; body: string }[];
}

/** Kierunek (transaction list spec §4.5): decided by `direction`, never by the sign of an amount. */
export type DirectionFilter = "all" | "debit" | "credit";

/** The filters of Transakcje and the search field, as the address carries them. All of them
 * narrow (AND); one that is off keeps every row. */
export interface ListFilters {
  /** Text of the search field; blank means no search. */
  query: string;
  /** "Bez kategorii" is on. */
  uncategorised: boolean;
  /** "Konto", the compatibility form: one account, `CASH_ACCOUNT` for cash entries, or `null` for
   * all. Today's callers (the chip bar, the address) set only this. It is read together with
   * `accounts` — see `selectedAccounts` — so one account here is the same as a set of one there.
   * The address task (transaction list spec §7 step 2) moves its callers to `accounts`. */
  accountId: string | null;
  /** "Konto", several: account ids, `CASH_ACCOUNT` among them for cash entries. Empty = all. */
  accounts: readonly string[];
  /** "Kategoria", the compatibility form: one category, or `null` for all. Read together with
   * `categories` — see `selectedCategories`. */
  categoryId: string | null;
  /** "Kategoria", several. Empty = all. A split transaction is kept when its own category (the
   * remainder) or any extra part is among them (§4.7). */
  categories: readonly string[];
  /** "Własne" is on. */
  ownOnly: boolean;
  /** "Kierunek". */
  direction: DirectionFilter;
  /** "Kwota" od: the smallest unsigned amount, in minor units of the row's own currency, inclusive;
   * `null` for no lower bound. A split transaction is compared by its whole amount. */
  fromMinor: number | null;
  /** "Kwota" do: the largest unsigned amount, inclusive; `null` for no upper bound. `fromMinor`
   * above `toMinor` keeps nothing. */
  toMinor: number | null;
  /** "Z komentarzem": only rows whose whole comment or a part comment is not blank. */
  withComment: boolean;
}

/** The value "Konto" takes for "Gotówka" (AC52). Cash has no account row to name, so the choice
 * has no uuid; this is also what the address carries (`konto=gotowka`). Not a uuid, so it can
 * never be taken for an account id. */
export const CASH_ACCOUNT = "gotowka";

export const NO_FILTERS: ListFilters = {
  query: "",
  uncategorised: false,
  accountId: null,
  accounts: [],
  categoryId: null,
  categories: [],
  ownOnly: false,
  direction: "all",
  fromMinor: null,
  toMinor: null,
  withComment: false,
};

/**
 * Text as search compares it: lower case, Polish diacritics removed, runs of
 * whitespace made one space, ends trimmed. `ą ć ę ń ó ś ź ż` decompose under
 * NFD into a letter and a combining mark, and the marks are dropped. `ł` has no
 * decomposition, so it is mapped by hand; without that `lodz` would not find
 * `Łódź`.
 */
export function foldForSearch(text: string): string {
  return text
    .toLowerCase()
    .replace(/ł/g, "l")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** The row has a whole or part comment that says something: not absent, not `null`, not only whitespace. */
export function hasComment(row: Pick<ListRow, "comment" | "partComments">): boolean {
  return (
    (row.comment != null && row.comment.trim() !== "") ||
    (row.partComments ?? []).some((comment) => comment.body.trim() !== "")
  );
}

/**
 * AC10, transaction list spec §4.8 and CZĘŚCI AC64: the row's merchant, its bank description, its
 * whole comment or any part comment contains the text, ignoring case and Polish diacritics.
 * `foldedQuery` is `foldForSearch` of what
 * the user typed; an empty one (also one of only spaces) matches every row. `foldForSearch` keeps
 * `#`, so `#chrzciny` is found in a comment that contains it and not in a merchant named
 * `chrzciny`.
 */
export function matchesSearch(
  row: Pick<ListRow, "merchantDisplay" | "descriptionRaw" | "comment" | "partComments">,
  foldedQuery: string,
): boolean {
  if (foldedQuery === "") return true;
  return [
    row.merchantDisplay,
    row.descriptionRaw,
    row.comment,
    ...(row.partComments ?? []).map((comment) => comment.body),
  ].some((text) => text != null && foldForSearch(text).includes(foldedQuery));
}

/**
 * The rows "Bez kategorii" keeps and counts (AC11): no category, and not
 * excluded from settlements. The second condition is §6.5's "the same exclusion
 * applies to every ... list count", read literally: an uncategorised row the
 * owner has switched out of the settlements needs no category, so it is neither
 * counted nor listed here, and it stays reachable under "Własne". Until job 2
 * adds the switch no row is excluded that way, so today this is `categoryId ===
 * null`.
 */
export function isUncategorised(
  row: Pick<ListRow, "categoryId" | "categoryIsOwnTransfer" | "excludedFromTotals" | "paired">,
): boolean {
  // A paired row is outside totals like an ignored one (sosna spec AC28), so it is not
  // "uncategorised work" either; its pair carries a category to it (AC29/AC30).
  return row.categoryId === null && !isOutsideTotals(row);
}

/** The number on the "Bez kategorii · N" chip: over the month's rows, before any
 * search or filter narrows them (AC11: "their count for the month"). */
export function countUncategorised(monthRows: readonly ListRow[]): number {
  return monthRows.filter(isUncategorised).length;
}

/** The accounts "Konto" selects: the set and the single compatibility value together. Empty = all. */
export function selectedAccounts(filters: Pick<ListFilters, "accountId" | "accounts">): Set<string> {
  const accounts = new Set<string>(filters.accounts);
  if (filters.accountId !== null) accounts.add(filters.accountId);
  return accounts;
}

/** The categories "Kategoria" selects: the set and the single compatibility value together.
 * Empty = all. A category named twice, or by an id nothing carries, changes nothing. */
export function selectedCategories(
  filters: Pick<ListFilters, "categoryId" | "categories">,
): Set<string> {
  const categories = new Set<string>(filters.categories);
  if (filters.categoryId !== null) categories.add(filters.categoryId);
  return categories;
}

/** A row `applyFilters` returns. Plain unless the "Kategoria" filter selected several parts of one
 * split transaction (transaction list spec §4.7). */
export interface MatchedRow extends PartRow {
  /** The parts of the transaction that are in the selected categories, largest amount first (ties
   * by category id, `splitParts`' order): what the row's badges show. `amountMinor` is their sum.
   * Absent on every other row: a plain transaction, or a split with one part selected, which is
   * that one part (`categoryId`, `amountMinor`). */
  matchedParts?: readonly SplitPart[];
}

/**
 * The transaction as the selected categories see it, or `null` when none of its parts is selected.
 * A plain transaction is itself. A split one with one selected part is that part, exactly what
 * `partIn` returns (split spec AC19). With several selected parts it is one row: the largest
 * selected part's category, the sum of the selected parts as its amount, `split` as in every part,
 * and `matchedParts` — never one row per part, so a transaction is not listed twice.
 */
function seenBy(row: ListRow, categories: ReadonlySet<string>): MatchedRow | null {
  const selected = expandSplit(row).filter(
    (part) => part.categoryId !== null && categories.has(part.categoryId),
  );
  const [first] = selected;
  if (first === undefined) return null;
  if (selected.length === 1) return first;
  return {
    ...first,
    amountMinor: selected.reduce((sum, part) => sum + part.amountMinor, 0),
    matchedParts: selected.map((part) => ({
      categoryId: part.categoryId as string,
      amountMinor: part.amountMinor,
      // #145: each part's own flag, so the figures cut this row back into parts that count by their
      // own category (`split.ts` `expandSplit`). Only when set, as on an extra part.
      ...(part.categoryOutsideTotals === true ? { categoryOutsideTotals: true } : {}),
    })),
  };
}

/** Search and every filter together, all of them narrowing (AND), in the order
 * given. Filters that are off keep every row.
 *
 * Every filter but "Kategoria" reads the whole transaction and keeps it whole — "Kwota" too: a
 * split transaction is compared by its whole amount, before any part is cut. "Kategoria" keeps a
 * transaction when its own category or any of its parts is among the selected, **once**, and gives
 * the selected parts in its place (`seenBy`): the part's category and amount for one selected part
 * (split spec §4, AC19), the sum of them for several (transaction list spec §4.7) — so the sums,
 * the totals card and the day headers over the rows returned count what is shown. A split with no
 * part in the selected categories is dropped. */
export function applyFilters(rows: readonly ListRow[], filters: ListFilters): MatchedRow[] {
  const folded = foldForSearch(filters.query);
  const accounts = selectedAccounts(filters);
  const categories = selectedCategories(filters);
  const kept = rows.filter((row) => {
    if (!matchesSearch(row, folded)) return false;
    if (filters.uncategorised && !isUncategorised(row)) return false;
    // AC52: "Gotówka" keeps only cash entries, which are the rows with no account.
    if (accounts.size > 0 && !accounts.has(row.accountId === null ? CASH_ACCOUNT : row.accountId)) {
      return false;
    }
    // AC12: "Własne" keeps rows excluded from settlements (§6.5) — an own
    // transfer or a row switched out by hand — not only the own-transfer category.
    if (filters.ownOnly && !isExcludedFromSettlements(row)) return false;
    // Kierunek is the stored direction, never the sign of an amount.
    if (filters.direction === "debit" && row.direction !== "DBIT") return false;
    if (filters.direction === "credit" && row.direction !== "CRDT") return false;
    // Kwota: unsigned, in the row's own currency, both ends inclusive; from > to keeps nothing.
    if (filters.fromMinor !== null && row.amountMinor < filters.fromMinor) return false;
    if (filters.toMinor !== null && row.amountMinor > filters.toMinor) return false;
    if (filters.withComment && !hasComment(row)) return false;
    return true;
  });
  if (categories.size === 0) return kept;
  return kept.flatMap((row) => seenBy(row, categories) ?? []);
}
