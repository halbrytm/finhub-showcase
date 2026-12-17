import { polishPlural } from "@shared/plural.ts";

// What a transaction row says about the budget (#204): the item its piece is pinned to, and whether
// a piece is flagged a one-off. Read in the same select as the rows themselves (`BUDGET_EMBEDS`),
// from `public.budget_pins` (`item_id` → `budget_items.name`) and `public.budget_one_offs`; the
// tables are `20261024100000_budget_pins.sql` §1. Types and one pure step, so a client component can
// import the type without pulling in a session.

/** The two embeds that ride along with a transaction's columns. A separate string, not part of
 * `TRANSACTION_COLUMNS`: the budget screens add `budget_pins!inner(item_id)` to those, and the same
 * relationship embedded twice would filter one with the other. */
export const BUDGET_EMBEDS = "budget_pins(part, item_id, budget_items(name)), budget_one_offs(part)";

/** What a row is drawn with (#204), already text. Absent on a row that is neither pinned nor flagged. */
export interface BudgetMarks {
  /** The line above the comment: the item's name, or „{n} pozycje” when the pieces of a split
   * transaction are pinned to several items; `null` when nothing is pinned (or the item's name is
   * not readable). */
  pinLabel: string | null;
  /** A piece is flagged a one-off (Jednorazowy). */
  oneOff: boolean;
}

/** The embeds of one transaction as PostgREST returns them. A many-to-one embed is an object; an
 * array is accepted too, as `commentsOf` accepts both shapes of its one-to-one embed. */
export interface EmbeddedBudget {
  budget_pins?:
    | {
        part: string | null;
        item_id: string;
        budget_items: { name: string } | { name: string }[] | null;
      }[]
    | null;
  budget_one_offs?: { part: string | null }[] | null;
}

const ITEM_FORMS = { one: "pozycja", few: "pozycje", many: "pozycji" } as const;

/** The marks of every record that has any, by transaction id. */
export function budgetMarksOf(records: readonly ({ id: string } & EmbeddedBudget)[]): Record<string, BudgetMarks> {
  const marks: Record<string, BudgetMarks> = {};
  for (const record of records) {
    const pins = record.budget_pins ?? [];
    const oneOff = (record.budget_one_offs ?? []).length > 0;
    if (pins.length === 0 && !oneOff) continue;
    // Pieces pinned to the same item count once: the line names items, not pieces.
    const items = new Map<string, string | null>();
    for (const pin of pins) {
      const embedded = pin.budget_items;
      const item = Array.isArray(embedded) ? embedded[0] : embedded;
      items.set(pin.item_id, item?.name ?? null);
    }
    let pinLabel: string | null = null;
    if (items.size === 1) pinLabel = [...items.values()][0] ?? null;
    else if (items.size > 1) pinLabel = `${items.size} ${polishPlural(items.size, ITEM_FORMS)}`;
    marks[record.id] = { pinLabel, oneOff };
  }
  return marks;
}
