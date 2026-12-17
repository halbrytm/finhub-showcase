import { shortDateLabel, warsawDate } from "@shared/calendar.ts";
import { createClient } from "@/lib/supabase/server";
import { authorLabel, commentStamp, commentsOf, readMemberNames, type EmbeddedComment, type MemberNames } from "@/lib/comments/read";
import { early, once } from "@/lib/early";
import { visibleTransactions } from "./visibility";
import { pairSectionOf, type PairSectionView } from "@/lib/pairs/details";
import { categoryFlagsMap, choicesOf, readAccountRows, toListRow, type CategoryChoice, type TransactionRecord } from "./data";
import { buildRows, type RowView } from "./view";
import { canSplitTransaction, plainAmount } from "@shared/transactions/split-edit.ts";
import { orderPartsForDisplay } from "@shared/transactions/split-badges.ts";
import { splitParts } from "@shared/transactions/split.ts";
import type { ColorGroup } from "@/components/category-drawer/colours";
import { OTHER_AUTHOR, SELF_AUTHOR, type CommentView } from "@/lib/comments/view";

// Everything the details screen reads for one transaction (job 2, spec §4.4, frame 10), through the
// signed-in member's own session: RLS decides what comes back, and the visibility helper decides
// that a paired or expired hold has no details. The row itself is drawn by the same mapping as the
// lists (`buildRows`), so its title, amount, badge and comment are what the list showed.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What the merchant name is said to come from (AC22). */
export const SOURCE_COUNTERPARTY = "nazwa podana przez bank";
export const SOURCE_DESCRIPTION = "nazwa z opisu transakcji";

/** The source line of a split transaction's card (P6): the frame's closing words are part of its
 * copy, because a split never reaches merchant memory (AC23). */
export const SPLIT_NOT_REMEMBERED = "podział nie trafia do pamięci sprzedawcy";

/** One row of the CZĘŚCI card (CZ1–CZ3). */
export interface SplitPartView {
  categoryId: string;
  /** The transaction's remainder (its own category), not an extra part; its comment, pin and flag are keyed `part` NULL. */
  remainder: boolean;
  /** The part's own comment (`transaction_part_comments`), with who wrote it and when; `null` for none. */
  comment: CommentView | null;
  /** The category's name, retired ones included: a part keeps its category. */
  name: string;
  colorGroup: ColorGroup;
  /** Unsigned, `158,50 zł`. */
  amount: string;
}

/** A split transaction as details draw it (AC15); `null` on `DetailsView` for a plain one. */
export interface SplitSummaryView {
  /** Every part, the remainder included: largest first, ties by category name. */
  parts: SplitPartView[];
  /** „podzielona ręcznie 8 paź · Maciek · podział nie trafia do pamięci sprzedawcy". */
  source: string;
}

/** What Podziel opens on: the transaction as saved. */
export interface SplitBasis {
  amountMinor: number;
  currency: string;
  /** The transaction's own category: the remainder's. `null` for an uncategorised one. */
  remainderCategoryId: string | null;
  /** The saved extra parts, largest first (ties by category name). */
  extraParts: { categoryId: string; amountMinor: number }[];
}

export interface DetailsView {
  row: RowView;
  /** `YYYY-MM`: the month the row belongs to, which decides the lock. */
  month: string;
  /** "16 wrz 2026". */
  dateText: string;
  /** Under the merchant: where the name came from; `null` for a cash entry or a row with no name. */
  merchantSource: string | null;
  /** The provenance line under the badge (AC23); `null` for an uncategorised row. */
  provenance: string | null;
  /** The full `description_raw`, or `null` when the bank gave none. */
  bankDescription: string | null;
  /** "Kontrahent od banku" value: the merchant name of a counterparty-sourced row. */
  counterparty: string | null;
  excluded: boolean;
  /** The category's name when it is an own-transfer one (changes the switch's subline). */
  ownTransferCategory: string | null;
  /** The own-transfer pair section (sosna spec §4.5, frames T4, T5) and where „Połącz" is offered. */
  pair: PairSectionView;
  /** The Kategoria card offers „Podziel na kategorie" exactly when this holds (AC1, AC2). */
  canSplit: boolean;
  /** `null` for a plain transaction; otherwise the CZĘŚCI card replaces the category card (AC15). */
  split: SplitSummaryView | null;
  /** What Podziel opens on. */
  splitBasis: SplitBasis;
}

interface DetailsRecord extends TransactionRecord {
  merchant_source: string | null;
  category_source: string | null;
  status: string;
  counterparty_number: string | null;
  /** The extra parts with who saved them and when (the database sets both on every save). */
  transaction_split_parts?: {
    category_id: string;
    amount_minor: number;
    updated_by: string | null;
    updated_at: string;
  }[];
  /** The part comments (spec 2026-11-09 §6): `part` NULL is the remainder's. */
  transaction_part_comments?: {
    part: string | null;
    body: string;
    updated_by: string;
    updated_at: string;
  }[];
}

const COLUMNS =
  "id, account_id, transaction_date_resolved, amount_minor, currency, direction, description_raw, merchant_display, merchant_source, category_id, category_source, status, counterparty_number, excluded_from_totals, hold_state, inserted_at, origin, created_by, transaction_comments(body, updated_by, updated_at), transaction_pair_members(pair_id), transaction_split_parts(category_id, amount_minor, updated_by, updated_at), transaction_part_comments(part, body, updated_by, updated_at)";

/** `null` when the id is not a uuid, or names no row the member may see. */
export async function loadDetails(id: string): Promise<DetailsView | null> {
  const opened = await openDetails(id);
  return opened === null ? null : opened.details;
}

/** Resolve an old hold link through the member's session, without making the hold visible. */
export async function loadPairedHoldTarget(id: string): Promise<string | null> {
  if (!UUID.test(id)) return null;
  const supabase = await createClient();
  // An expired, unpaired hold deliberately keeps the app's not-found: it has no booked target.
  const { data: hold, error: holdError } = await supabase
    .from("transactions")
    .select("paired_with")
    .eq("id", id)
    .eq("status", "HOLD")
    .eq("hold_state", "paired")
    .maybeSingle();
  if (holdError) throw new Error(`transaction hold: ${holdError.message}`);
  if (hold?.paired_with == null) return null;

  const { data: booked, error: bookedError } = await visibleTransactions(
    supabase.from("transactions").select("id").eq("id", hold.paired_with).eq("status", "BOOK"),
  ).maybeSingle();
  if (bookedError) throw new Error(`transaction target: ${bookedError.message}`);
  return booked?.id ?? null;
}

/**
 * `loadDetails` in its two rounds (#114), for the screen that writes in between: the row itself is
 * read first (with the categories and the accounts beside it, which do not depend on it), and this
 * resolves as soon as it is known whether the member may see it — `null` when not — with the rest of
 * the view still reading (`details`). The details page clears "new" only once this is non-null, so the
 * write never runs for a row the member cannot see, and runs beside the reads that follow.
 */
export async function openDetails(id: string): Promise<{
  id: string;
  details: Promise<DetailsView>;
  /** The row as read, and the categories and accounts read beside it: for a section of the same screen
   * that draws from them (the BUDŻET section), so the screen reads each of them once (#114). */
  record: TransactionRecord;
  choices: ReturnType<typeof choicesOf>;
} | null> {
  if (!UUID.test(id)) return null;
  const supabase = await createClient();

  const accountRows = early(readAccountRows(supabase));
  const choices = early(choicesOf(supabase, accountRows));
  const { data, error } = await visibleTransactions(
    supabase.from("transactions").select(COLUMNS).eq("id", id),
  ).maybeSingle();
  if (error) throw new Error(`transaction: ${error.message}`);
  if (data === null) return null;
  const record = data as unknown as DetailsRecord;
  return { id: record.id, details: early(detailsOf(supabase, record, choices, accountRows)), record, choices };
}

/** Everything else the screen draws of a visible `record`: one round, every read beside the others. */
async function detailsOf(
  supabase: Supabase,
  record: DetailsRecord,
  choices: ReturnType<typeof choicesOf>,
  accountRows: ReturnType<typeof readAccountRows>,
): Promise<DetailsView> {
  // The member names, read at most once: the comment's author and the split's saver both need them.
  const names = once(() => readMemberNames(supabase));
  // Reads that do not wait for the categories go out now.
  const provenance = early(provenanceOf(supabase, record));
  const { categories, accounts } = await choices;
  const categoryFlags = categoryFlagsMap(categories);
  const listRow = toListRow(record, categoryFlags);
  const [comments, pair, split] = await Promise.all([
    commentsOf(supabase, [{ id: record.id, transaction_comments: record.transaction_comments as EmbeddedComment }], names),
    pairSectionOf({
      supabase,
      record,
      accountNames: new Map(accounts.map((account) => [account.id, account.name])),
      ownTransferCategoryIds: new Set(categories.filter((c) => c.isOwnTransfer).map((c) => c.id)),
      outsideTotalsCategoryIds: new Set(categories.filter((c) => c.countsInTotals === false).map((c) => c.id)),
      ownNumbers: accountRows,
    }),
    splitSummaryOf(record, listRow, categories, names),
  ]);
  const rows = buildRows(
    {
      rows: [],
      pendingIds: record.hold_state === "pending" ? [record.id] : [],
      newIds: [],
      comments,
      categories,
      accounts,
    },
    [toListRow(record, categoryFlags)],
  );
  // `buildRows` maps each row it is given to one view, so the one row is always there.
  const row = rows[0]!;

  const isCash = record.origin === "manual";
  const merchant = record.merchant_display?.trim() || null;
  const counterparty = !isCash && record.merchant_source === "counterparty" ? merchant : null;
  const category = categories.find((entry) => entry.id === record.category_id);

  return {
    row,
    month: record.transaction_date_resolved.slice(0, 7),
    dateText: `${shortDateLabel(record.transaction_date_resolved)} ${record.transaction_date_resolved.slice(0, 4)}`,
    merchantSource:
      isCash || merchant === null
        ? null
        : record.merchant_source === "counterparty"
          ? SOURCE_COUNTERPARTY
          : SOURCE_DESCRIPTION,
    provenance: await provenance,
    bankDescription:
      record.description_raw === null || record.description_raw.trim() === "" ? null : record.description_raw,
    counterparty,
    excluded: record.excluded_from_totals,
    ownTransferCategory: category?.isOwnTransfer ? category.name : null,
    pair,
    canSplit: canSplitTransaction({
      status: record.status,
      holdState: record.hold_state,
      paired: record.transaction_pair_members != null,
      categoryIsOwnTransfer: category?.isOwnTransfer === true,
      amountMinor: record.amount_minor,
    }),
    split,
    splitBasis: {
      amountMinor: record.amount_minor,
      currency: record.currency,
      remainderCategoryId: record.category_id,
      extraParts: orderPartsForDisplay(
        (record.transaction_split_parts ?? []).map((part) => ({
          categoryId: part.category_id,
          amountMinor: part.amount_minor,
          name: categories.find((entry) => entry.id === part.category_id)?.name ?? "",
        })),
      ).map(({ categoryId, amountMinor }) => ({ categoryId, amountMinor })),
    },
  };
}

/** The CZĘŚCI card (AC15, CZĘŚCI AC1): every part with its amount, largest first with ties by
 * name, and the line naming when and who saved the split last (the parts' `updated_at` and
 * `updated_by`, written by the database on every save). */
async function splitSummaryOf(
  record: DetailsRecord,
  listRow: ReturnType<typeof toListRow>,
  categories: readonly CategoryChoice[],
  readNames: () => Promise<MemberNames>,
): Promise<SplitSummaryView | null> {
  const extras = record.transaction_split_parts ?? [];
  if (extras.length === 0) return null;

  const byId = new Map(categories.map((category) => [category.id, category]));
  const partComments = record.transaction_part_comments ?? [];
  // The names are read only when a part comment has an author to name (`readNames` is read once per render).
  const memberNames = partComments.length === 0 ? null : await readNames();
  const commentOf = (part: string | null): CommentView | null => {
    const found = partComments.find((comment) => comment.part === part);
    if (found === undefined || memberNames === null) return null;
    return {
      body: found.body,
      author: authorLabel(found.updated_by, memberNames.callerId, memberNames.names),
      stamp: commentStamp(found.updated_at),
      updatedAt: found.updated_at,
    };
  };
  const parts = orderPartsForDisplay(
    splitParts(listRow).map((part) => ({
      categoryId: part.categoryId,
      amountMinor: part.amountMinor,
      name: byId.get(part.categoryId)?.name ?? "",
    })),
  ).map((part) => ({
    categoryId: part.categoryId,
    remainder: part.categoryId === record.category_id,
    comment: commentOf(part.categoryId === record.category_id ? null : part.categoryId),
    name: part.name,
    colorGroup: byId.get(part.categoryId)?.colorGroup ?? ("neutral" as const),
    amount: plainAmount(part.amountMinor, record.currency),
  }));

  // One save writes every part with one `now()`, so the latest of them is the save.
  const last = extras.reduce((latest, part) => (part.updated_at > latest.updated_at ? part : latest));
  const { names, callerId } = await readNames();
  // The member's display name; a member with no profile is „Ty" for the caller and „Druga osoba"
  // for the other one, as on a comment (spec §6.3).
  const member =
    last.updated_by === null
      ? null
      : names.get(last.updated_by)?.trim() ||
        (last.updated_by === callerId ? SELF_AUTHOR : OTHER_AUTHOR);
  const when = shortDateLabel(warsawDate(new Date(last.updated_at)));
  return {
    parts,
    source: ["podzielona ręcznie " + when, member, SPLIT_NOT_REMEMBERED]
      .filter((piece): piece is string => piece !== null)
      .join(" · "),
  };
}

type Supabase = Awaited<ReturnType<typeof createClient>>;

/** R08: where the category came from. `manual` is dated by the latest logged category change of
 * the row; a cash entry that was never edited has only its insert entry, which dates it. */
async function provenanceOf(supabase: Supabase, record: DetailsRecord): Promise<string | null> {
  if (record.category_id === null) return null;
  switch (record.category_source) {
    case "merchant":
      return "z pamięci sprzedawcy";
    case "import":
      return "ręcznie";
    case "pair":
      return "z pary";
    case "manual": {
      const { data, error } = await supabase
        .from("activity_log")
        .select("at")
        .eq("entity", "transaction")
        .eq("entity_id", record.id)
        .or("field.eq.category_id,action.eq.insert")
        .order("at", { ascending: false })
        .order("id", { ascending: false })
        .limit(1);
      if (error) throw new Error(`activity_log: ${error.message}`);
      const at = (data as { at: string }[])[0]?.at;
      return at === undefined
        ? "ręcznie"
        : `ręcznie · ${shortDateLabel(warsawDate(new Date(at)))}`;
    }
    default:
      return null;
  }
}
