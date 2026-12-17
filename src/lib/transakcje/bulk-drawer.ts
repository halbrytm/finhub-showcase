import { chunk } from "@shared/categorise/postgrest.ts";
import { monthRange } from "@shared/calendar.ts";
import { early } from "@/lib/early";
import { createClient } from "@/lib/supabase/server";
import { commentsOf } from "@/lib/comments/read";
import { readCategoryChoices, type DrawerCategory } from "./category-choices";
import {
  categoryFlagsMap,
  newIdsOf,
  partnerAccountsOf,
  readTransactions as readListRecords,
  sharedReads,
  toListRow,
  type MonthData,
  type TransactionRecord,
} from "./data";
import { canRemember, readTransactions } from "./merchant-state";
import { buildRowsById, type RowView } from "./view";
import { visibleTransactions } from "./visibility";

// Everything the bulk category drawer needs (spec §4.5, frame 09) for a set of selected rows: the
// rows themselves with their current categories, how many of them already have one (the overwrite
// warning, AC27), how many distinct merchants they come from (the toggle's "{m}"), and what both
// drawers offer to pick from. Read when the drawer opens, through the signed-in user's own
// session, by `POST /transakcje/zbiorcza`; the client draws it and decides nothing.
//
// The selection can hold rows the screen never loaded (§4.5 "Wszystkie bez kategorii" reaches past
// the first page of 50), so the rows come from here and not from the client.
//
// Only the selected rows are read (#119), by id, not the whole month they are in: a row is drawn
// from its own record, the month's other rows never entered it. A selected row must still be a
// transaction of `month` (or of one of `months`) that the caller can see — the same date range and
// the same visibility as `loadMonth` — or the answer is `null`. The reads that depend only on the ids
// go out together; what depends on the rows (who is new, the commenters' names, the pairs) follows.

export interface BulkDrawerData {
  /** The selected rows, newest first. */
  rows: (RowView & { categorySource?: "merchant" | "import" | "manual" | null })[];
  /** `k` of the warning: how many of `rows` carry a category now, the split ones apart (a pick
   * skips them, it does not overwrite them). */
  categorisedCount: number;
  /** `m` of the toggle: the distinct merchant keys among the rows the single drawer would let a
   * member remember for (`canRemember`). */
  merchantCount: number;
  categories: DrawerCategory[];
  frequent: string[];
  frequentSharePercent: number | null;
}

// A filter travels in the request URL, and an id is 36 characters: a hundred of them is a URL no
// proxy refuses (`merchant-state.ts`'s `IDS_PER_QUERY`, for the same reason).
const IDS_PER_QUERY = 100;

/** The visible transactions among `ids`, newest first (resolved date, then id, both descending: the
 * list's order, and the order `loadMonth` reads a month in). The chunks are read together. */
async function readSelected(
  supabase: Awaited<ReturnType<typeof createClient>>,
  ids: readonly string[],
): Promise<TransactionRecord[]> {
  const chunks = await Promise.all(
    chunk(ids, IDS_PER_QUERY).map((part) => readListRecords(supabase, (query) => query.in("id", part))),
  );
  // ISO dates and uuids compare as strings in the order Postgres sorts them.
  return chunks.flat().sort((a, b) => {
    if (a.transaction_date_resolved !== b.transaction_date_resolved) {
      return a.transaction_date_resolved < b.transaction_date_resolved ? 1 : -1;
    }
    return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
  });
}

/** Which of `ids` the caller can no longer see (a hold paired or expired by a sync while the selection
 * was open). The bulk drawer's reads answer 404 for such a selection and name these, so the screen drops
 * them from the selection instead of failing on every retry (audit F24). Ids only; no row is read. */
export async function goneAmong(ids: readonly string[]): Promise<string[]> {
  const supabase = await createClient();
  const unique = [...new Set(ids)];
  const chunks = await Promise.all(
    chunk(unique, IDS_PER_QUERY).map(async (part) => {
      const { data, error } = await visibleTransactions(supabase.from("transactions").select("id").in("id", part));
      // Only a code is exposed: an error's message can quote a value.
      if (error) throw Object.assign(new Error("bulk drawer: visibility read failed"), { code: error.code });
      return (data as { id: string }[]).map((row) => row.id);
    }),
  );
  const seen = new Set(chunks.flat());
  return unique.filter((id) => !seen.has(id));
}

/** `null` when any of `ids` is not a transaction of `month` (or of one of `months`, for a selection
 * that spans several, as Home's can) that the caller can see. */
export async function loadBulkDrawer(
  month: string,
  ids: readonly string[],
  now: Date,
  months: readonly string[] | null = null,
): Promise<BulkDrawerData | null> {
  const supabase = await createClient();
  const wanted = new Set(ids);
  const reads = sharedReads(supabase);

  // Everything that depends on the ids alone, together.
  const records = early(readSelected(supabase, [...wanted]));
  const facts = early(readTransactions(supabase, [...wanted]));
  const rowChoices = reads.choices();
  const member = reads.member();
  const pickChoices = early(readCategoryChoices(supabase, now));

  // A transaction "of a month" is one `loadMonth` would read for it: resolved within the month.
  const ranges = (months === null || months.length === 0 ? [month] : [...new Set(months)]).map(monthRange);
  const selected = (await records).filter((record) =>
    ranges.some(
      ({ from, toExclusive }) =>
        record.transaction_date_resolved >= from && record.transaction_date_resolved < toExclusive,
    ),
  );
  if (selected.length !== wanted.size) return null;

  // Then what depends on the rows.
  const [{ categories, accounts }, newIds, comments, partnerAccounts, factList, choices] = await Promise.all([
    rowChoices,
    member.then((seen) => newIdsOf(supabase, seen, selected, reads.cleared)),
    commentsOf(supabase, selected, reads.names),
    partnerAccountsOf(supabase, selected, reads.partners),
    facts,
    pickChoices,
  ]);
  const categoryFlags = categoryFlagsMap(categories);
  const data: MonthData = {
    rows: selected.map((record) => toListRow(record, categoryFlags)),
    pendingIds: selected.filter((record) => record.hold_state === "pending").map((record) => record.id),
    newIds,
    comments,
    partnerAccounts,
    categories,
    accounts,
  };
  const rows = buildRowsById(data, wanted);

  // A split row is left alone by the pick (split spec §4, AC26): it is not "overwritten" by the
  // warning's reckoning, and it teaches no merchant, so it adds nothing to the toggle's "{m}".
  const split = new Set(data.rows.filter((row) => (row.extraParts?.length ?? 0) > 0).map((row) => row.id));
  const categorisedCount = data.rows.filter((row) => row.categoryId !== null && !split.has(row.id)).length;

  // Only a merchant the pick could remember for counts: a row the single drawer would not offer
  // the toggle for (no key, a transfer with no title key) adds nothing to "{m}", and a selection
  // of such rows alone has no toggle at all.
  const merchantKeys = new Set(
    factList
      .filter((fact) => !split.has(fact.id))
      .flatMap((fact) => (canRemember(fact) && fact.merchantKey !== null ? [fact.merchantKey] : [])),
  );

  return {
    rows: rows.map((row) => ({ ...row, categorySource: factList.find((fact) => fact.id === row.id)?.categorySource ?? null })),
    categorisedCount,
    merchantCount: merchantKeys.size,
    categories: choices.categories,
    frequent: choices.frequent,
    frequentSharePercent: choices.frequentSharePercent,
  };
}
