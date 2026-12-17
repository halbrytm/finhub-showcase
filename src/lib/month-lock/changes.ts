import { monthRange } from "@shared/calendar.ts";
import type { Supabase } from "@/lib/transakcje/merchant-state";
import { visibleTransactions } from "@/lib/transakcje/visibility";

// "Zmieniono po zamknięciu" (soft close, AC7): which transactions of a closed month were inserted
// after the close or changed after it. Computed at read time from `transactions.inserted_at` and
// the activity log against `closed_months.closed_at`; nothing is stored. The caller intersects the
// result with the rows it lists, so a deleted cash entry or a paired or expired hold, which no list
// shows, is never counted.
//
// The `field` values the triggers write for a change that counts (migrations 20260930170000 and
// 20261001110000): `category_id` and `excluded_from_totals` for every row (bank rows by
// `log_transaction_changes`, cash rows by `log_cash_row_changes`, which logs every column that
// changed under its own name); and, for a cash entry, the columns the cash sheet writes besides the
// category: `amount_minor`, `direction`, `transaction_date_resolved`, `merchant_display`.
// `category_source` is left out: it moves only with the category.
const COUNTED_FIELDS = [
  "category_id",
  "excluded_from_totals",
  "amount_minor",
  "direction",
  "transaction_date_resolved",
  "merchant_display",
  // Sosna spec AC42: a pair formed or made by hand on a transaction (migration 20261004160000
  // logs one entry per side, field `pair`).
  "pair",
  // Split spec AC24: a split saved, changed or dropped (migration 20261009100000 logs one entry per
  // save, and one when an amount change drops the parts, field `split`).
  "split",
];

// PostgREST answers at most `max_rows` (1000) per request, so both reads go in windows.
const WINDOW = 1000;

async function readIds(
  read: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>,
  column: "id" | "entity_id",
  what: string,
): Promise<string[]> {
  const ids: string[] = [];
  for (let offset = 0; ; offset += WINDOW) {
    const { data, error } = await read(offset, offset + WINDOW - 1);
    if (error) throw new Error(`${what}: ${error.message}`);
    const window = data as Record<string, string>[];
    ids.push(...window.map((row) => row[column] as string));
    if (window.length < WINDOW) break;
  }
  return ids;
}

/** The ids of the transactions dated in `month` that were inserted, or changed in a counted field,
 * after `closedAt`. The inserted ones are read through the visibility rule; the logged ones are not,
 * so the caller intersects the result with the rows it lists. */
export async function readChangedAfterClose(
  supabase: Supabase,
  month: string,
  closedAt: string,
): Promise<Set<string>> {
  const { from, toExclusive } = monthRange(month);
  const [inserted, logged] = await Promise.all([
    readIds(
      (low, high) =>
        visibleTransactions(supabase.from("transactions").select("id"))
          .gte("transaction_date_resolved", from)
          .lt("transaction_date_resolved", toExclusive)
          .gt("inserted_at", closedAt)
          .order("id")
          .range(low, high),
      "id",
      "transactions",
    ),
    readIds(
      (low, high) =>
        supabase
          .from("activity_log")
          .select("entity_id")
          .eq("entity", "transaction")
          .gt("at", closedAt)
          .in("field", COUNTED_FIELDS)
          .order("id")
          .range(low, high),
      "entity_id",
      "activity_log",
    ),
  ]);
  return new Set([...inserted, ...logged]);
}
