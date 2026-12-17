import type { CategoryGroupView } from "@/lib/transakcje/view";
import { EmptyState } from "./empty-state";
import { TransactionRow } from "./transaction-row";

// The "Wg kategorii" view (spec §4.3, AC15): the whole filtered month at once, one group per
// category, in the order the server gives (`groupByCategory`). No paging and no client state: a
// month is a few hundred rows (§6.6), so there is no cursor and nothing to fetch, and this is a
// server component that only draws.
//
// A group header is drawn as a day header is (frame 07): a rule under it, and a figure on the
// right that is the net, "poza wydatkami" or "—". The name and the row count are on the left;
// the count is always there, "0 transakcji" when no row of the group counts. The rows are the
// same row component as the chronological list's, which draws no date of its own: there the day
// header gives it, and here there is none.
export function CategoryGroups({
  groups,
  emptyMessage,
  searching = false,
}: {
  groups: readonly CategoryGroupView[];
  /** What to say when there is nothing to list. */
  emptyMessage: { title: string; hint: string | null };
  /** A search is on: rows are numbered for the search-tap event. No row shows a date when narrowed (#231). */
  searching?: boolean;
}) {
  if (groups.length === 0) return <EmptyState {...emptyMessage} />;

  const searchPositions = searching ? new Map(groups.flatMap((group) => group.rows).map((row, index) => [row.id, index + 1])) : null;
  return (
    <div className="flex flex-col gap-[18px]">
      {groups.map((group) => (
        <section key={group.key} aria-label={group.name} className="flex flex-col gap-2">
          <div className="flex items-end justify-between gap-3 border-b border-line pb-2">
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="t-label truncate text-ink-muted uppercase">{group.name}</span>
              <span className="t-meta text-ink-muted">{group.count}</span>
            </div>
            <span className="t-caption font-semibold whitespace-nowrap text-ink-muted">
              {group.net.text}
            </span>
          </div>
          <ul className="flex flex-col gap-2">
            {group.rows.map((row) => (
              <TransactionRow key={row.id} row={row} searchPosition={searchPositions?.get(row.id)} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
