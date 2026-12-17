import { describe, expect, it } from "vitest";
import { NO_FILTERS, type ListRow } from "../../supabase/functions/_shared/transactions/filter.ts";
import { decodeCursor } from "../../supabase/functions/_shared/transactions/keyset.ts";
import { parseRangeCursor } from "../../src/lib/transakcje/cursor.ts";
import { heldOf, rangeOf, withRange, TOP_CURSOR, BOTTOM_CURSOR } from "../../src/lib/transakcje/held.ts";
import { cursorRow } from "../../src/lib/transakcje/row-order.ts";
import { buildMonthPage } from "../../src/lib/transakcje/view.ts";
import { categoryFlagsMap, toListRow, type MonthData } from "../../src/lib/transakcje/data.ts";
import type { ListSort } from "../../src/lib/transakcje/query.ts";

// #170 (T2), written by /cto from S1–S4 of `.ai/review/fix-170-impl.md`: a re-read of the held run
// (after a pick, undo, comment, cash save or a return to the list) must give back the same rows in
// the active sort's order. Server (`buildMonthPage` range case) and client (`withRange`) together,
// as `transaction-list.tsx` runs them. Every value and id is invented.

const categories: MonthData["categories"] = [
  { id: "food", name: "Invented food", active: true, isOwnTransfer: false, countsInTotals: true, colorGroup: "neutral" },
];
const flags = categoryFlagsMap(categories);
const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`;

// Row n: amounts deliberately not in date order, so an amount sort and the date order disagree.
function load(n: number): ListRow {
  return toListRow({
    id: id(n), account_id: "account-a", transaction_date_resolved: `2026-06-${String((n % 28) + 1).padStart(2, "0")}`,
    amount_minor: ((n * 7919) % 100000) + 100, currency: "PLN", direction: "DBIT", category_id: "food",
    excluded_from_totals: false, description_raw: null, merchant_display: `Invented ${n}`,
    transaction_split_parts: [],
  }, flags);
}
const month = (count: number): MonthData => ({
  rows: Array.from({ length: count }, (_, i) => load(i + 1)), categories, accounts: [], pendingIds: [], newIds: [],
});

/** One re-read as the list runs it: the range of the held run, the server's answer, the merge. */
function reread(data: MonthData, sort: ListSort, held: ReturnType<typeof heldOf>) {
  const range = rangeOf(held)!;
  const answer = buildMonthPage(data, NO_FILTERS, {
    // The route's own parser (`pageRequestOf`): since the #170 addendum a range end may carry its row's amount.
    kind: "range", from: parseRangeCursor(range.from)!, to: parseRangeCursor(range.to)!,
  }, sort);
  return { answer, merged: withRange(held, answer, range.from, range.to, sort) };
}
const ids = (rows: { id: string }[]) => rows.map((r) => r.id);

const SORTS: ListSort[] = ["kwota-malejaco", "kwota-rosnaco", "chronologicznie", "kategorie"];

describe("#170 S1/S2: a re-read under every sort keeps the held rows", () => {
  it.each(SORTS)("%s, a whole month in one page (both ends open): nothing is lost", (sort) => {
    const data = month(12);
    const opening = buildMonthPage(data, NO_FILTERS, { kind: "opening" }, sort);
    expect(opening.rows).toHaveLength(12);
    const held = heldOf(opening);
    expect(rangeOf(held)).toEqual({ from: TOP_CURSOR, to: BOTTOM_CURSOR });
    const { answer, merged } = reread(data, sort, held);
    expect(ids(answer.rows)).toEqual(ids(opening.rows));
    expect(ids(merged.rows)).toEqual(ids(opening.rows));
  });

  it.each(SORTS)("%s, a month longer than one page (top open, bottom bounded): the top rows stay", (sort) => {
    const data = month(80);
    const opening = buildMonthPage(data, NO_FILTERS, { kind: "opening" }, sort);
    expect(opening.next).not.toBeNull();
    const held = heldOf(opening);
    const { answer, merged } = reread(data, sort, held);
    expect(ids(answer.rows)).toEqual(ids(opening.rows));
    expect(ids(merged.rows)).toEqual(ids(opening.rows));
    expect(merged.next).toBe(held.next);
  });

  it.each(["kwota-malejaco", "kwota-rosnaco"] as ListSort[])(
    "%s: a row the change removed disappears, the rest keep their order",
    (sort) => {
      const data = month(12);
      const opening = buildMonthPage(data, NO_FILTERS, { kind: "opening" }, sort);
      const held = heldOf(opening);
      const removed = opening.rows[0]!.id;
      const after: MonthData = { ...data, rows: data.rows.filter((r) => r.id !== removed) };
      const { merged } = reread(after, sort, held);
      expect(ids(merged.rows)).toEqual(ids(opening.rows).filter((x) => x !== removed));
    },
  );
});

describe("#170 S2: the end cursors stand beyond every row of the active order", () => {
  const top = decodeCursor(TOP_CURSOR)!;
  const bottom = decodeCursor(BOTTOM_CURSOR)!;
  const huge = { amountMinor: 9_000_000_000_00, resolvedDate: "2026-06-01", id: id(1) };
  const tiny = { amountMinor: 0, resolvedDate: "2026-06-02", id: id(2) };
  it("largest first: TOP above the largest amount, BOTTOM below zero", () => {
    expect(cursorRow("kwota-malejaco", top, []).amountMinor).toBeGreaterThan(huge.amountMinor);
    expect(cursorRow("kwota-malejaco", bottom, []).amountMinor).toBeLessThan(tiny.amountMinor);
  });
  it("smallest first: TOP below zero, BOTTOM above the largest amount", () => {
    expect(cursorRow("kwota-rosnaco", top, []).amountMinor).toBeLessThan(tiny.amountMinor);
    expect(cursorRow("kwota-rosnaco", bottom, []).amountMinor).toBeGreaterThan(huge.amountMinor);
  });
});

// #170 addendum (/cto, 2026-10-30): the held run's last row is deleted (a cash entry) before the re-read. Without its
// amount the server put the range's end at amount 0 and returned every row below the held run as well.
describe("#170 addendum: a deleted row at the held run's end still bounds the re-read", () => {
  it.each(["kwota-malejaco", "kwota-rosnaco"] as ListSort[])("%s: no row from beyond the held run comes back", (sort) => {
    const data = month(80);
    const opening = buildMonthPage(data, NO_FILTERS, { kind: "opening" }, sort);
    expect(opening.next).not.toBeNull();
    const held = heldOf(opening);
    const last = opening.rows.at(-1)!.id;
    const after: MonthData = { ...data, rows: data.rows.filter((r) => r.id !== last) };
    const { answer, merged } = reread(after, sort, held);
    const expected = ids(opening.rows).filter((x) => x !== last);
    expect(ids(answer.rows)).toEqual(expected);
    expect(ids(merged.rows)).toEqual(expected);
  });
});
