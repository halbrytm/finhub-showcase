/**
 * The input contract of the budget's pure functions (.ai/specs/2026-10-19-budget-2027.md, task B5a,
 * §11). The tables do not exist yet: B1 (plan tables) and B3a (pins and flags) build their columns
 * to match these shapes, and B5b's loader fills them. Every field says what it means and where the
 * spec defines it.
 *
 * Months. A plan's month is a whole number 1–12 of the plan's year (1 = January); a line's
 * `months` array is indexed `month − 1`. A transaction's month is decided by its `resolvedDate`
 * (`transactions.transaction_date_resolved`, spec §4.1, R04), never by a bank field.
 *
 * Money: integer grosze, unsigned in every input; a transaction's direction is its own field
 * (`ListRow.direction`), never the sign of a number (AGENTS.md, Conventions).
 *
 * Dependency-free with no I/O (AGENTS.md, "Domain logic goes in supabase/functions/_shared/").
 */

import type { ListRow } from "../transactions/filter.ts";

/** The currency every plan is drawn in (spec §3 last bullet: the budget behaves as Miesiąc does,
 * whose figures are drawn in PLN — `BASE_CURRENCY`, `src/lib/transakcje/view.ts:40`). A plan has no
 * currency column; this is the one place that names it. */
export const PLAN_CURRENCY = "PLN";

/** A category's side on the budget screens (spec §4.3, the R07 exception). */
export type Side = "wydatki" | "przychody" | "poza_planem";

/** The two sides a line, a total and a net can be on. *Poza planem* has neither a line (AC12) nor
 * a net. */
export type CountedSide = Exclude<Side, "poza_planem">;

/** An item's kind (spec §4.5): *wydatek* (an expense) or *wpływ* (an inflow). */
export type ItemKind = "wydatek" | "wplyw";

/**
 * A piece's `part` (spec §4.3): `null` for an unsplit transaction or a split transaction's
 * remainder, else the extra part's category id (`transaction_split_parts.category_id`).
 */
export type PiecePart = string | null;

/**
 * One pin (`budget_pins`, spec §6; written by B3a): a piece pinned to an item. A piece has at most
 * one pin (§4.5); a pinned piece is never flagged.
 */
export interface Pin {
  /** `transactions.id` of the pinned piece's transaction. */
  transactionId: string;
  /** The piece within the transaction; see `PiecePart`. */
  part: PiecePart;
  /** `budget_items.id` of the item it is pinned to — of this plan or of another year's (§4.5: a
   * December deposit for next year's holiday). */
  itemId: string;
  /** That item's kind. Carried on the pin, not looked up in the plan, so that a pin to another
   * year's item counts on its item's side too (§4.8 "whatever its category's side"; spec §13 #9). */
  itemKind: ItemKind;
}

/** One *jednorazowy* flag (`budget_one_offs`, spec §6; written by B3a). */
export interface Flag {
  /** `transactions.id` of the flagged piece's transaction. */
  transactionId: string;
  /** The piece within the transaction; see `PiecePart`. */
  part: PiecePart;
}

/** What the counted-piece and base-net functions read: the month's transactions and the marks on
 * them. */
export interface PieceInput {
  /**
   * Transactions as Miesiąc's loader gives them (`ListRow`, `_shared/transactions/filter.ts`):
   * which rows — pending holds included exactly as Miesiąc includes them — is the loader's call
   * (B5b); they are taken as given. Splits are expanded here (`expandSplits`); rows outside totals
   * (`isOutsideTotals`) are dropped here. Rows outside the asked month are ignored.
   */
  rows: readonly ListRow[];
  /** Every pin that may touch these rows. A pin whose piece is not among the counted pieces is
   * ignored (§8: a pinned piece that becomes outside totals counts nowhere). Two pins on one piece,
   * or a pin and a flag on one piece, are refused as an error: B3a makes both impossible (§4.5). */
  pins: readonly Pin[];
  /** Every flag that may touch these rows. Unknown pieces are ignored, as for `pins`. */
  flags: readonly Flag[];
  /** Every category's side in the plan of the pieces' year (§11 „Decided by /cto”: a piece's side
   * is its category's side in the plan of its calendar year). `budget_category_sides`; B1 gives
   * every category one (§4.3), so a counted piece whose category is missing here is an error. */
  sides: ReadonlyMap<string, Side>;
}

/** One month of a line (`budget_line_months`, spec §6). */
export interface LineMonth {
  /** The line's amount for the month, grosze; zero or negative is valid (a prefilled net can be below zero). */
  amountMinor: number;
  /** The month's refund, grosze (p% of a possibly negative amount, so may be negative), **stored resolved** (§11 „Decided by /cto”): read, never
   * computed here. 0 on a line that is not *refundowana*. */
  refundMinor: number;
}

/** One line of a plan (`budget_lines`, spec §4.4, §6). */
export interface PlanLine {
  /** `category`: one category's own line. `drobne`: the plan's one „Drobne wydatki” line, whose
   * member categories are `Plan.drobneMembers`. */
  kind: "category" | "drobne";
  /** The line's category for `kind: "category"`; `null` for `kind: "drobne"`. */
  categoryId: string | null;
  /** Exactly 12 months, January first. */
  months: readonly LineMonth[];
}

/** One payment or one refund of an item (`budget_item_payments`, `budget_item_refunds`). */
export interface ItemAmount {
  /** A month of the plan's year, 1–12 (§4.5); for a refund, of the year `ItemRefund.yearOffset`
   * names. */
  month: number;
  /** Grosze, > 0 (AC30). */
  amountMinor: number;
}

/** One refund of a *wydatek* item (`budget_item_refunds`; §4.5 amended 2026-10-27). */
export interface ItemRefund extends ItemAmount {
  /** `budget_item_refunds.year_offset`: 0 — `month` is of the plan's year; 1 — of the next year
   * (AC30). Absent means 0, the column's default. Read through `refund-year.ts`, never directly. */
  yearOffset?: 0 | 1;
}

/** One item of a plan (`budget_items`, spec §4.5). */
export interface PlanItem {
  /** `budget_items.id`. */
  id: string;
  /** *wydatek* or *wpływ*. */
  kind: ItemKind;
  /** The item's category (`categories.id`). Not read by the month's figures: an item counts by its
   * kind (§4.8). */
  categoryId: string;
  /** A suggestion copied from the year before and not yet kept (§4.7): counts in no planned figure
   * (§4.2, AC8). */
  suggestion: boolean;
  /** One or more payments (AC29). */
  payments: readonly ItemAmount[];
  /** Planned refunds; a *wydatek* only (§4.5), each in the plan's year or the next
   * (`refund-year.ts`). The planned figures read them for a *wydatek* alone (§4.8: planned inflows
   * sum a *wpływ* item's payments only). */
  refunds: readonly ItemRefund[];
}

/** A category as the budget reads it. */
export interface PlanCategory {
  /** `categories.id`. */
  id: string;
  /** `false` once the category is retired (`src/lib/categories/manage.ts`; §4.4 „Retired
   * categories”). */
  active: boolean;
}

/** A plan as the month's figures read it: the **current plan** (§4.2). */
export interface Plan {
  /** The plan's calendar year. */
  year: number;
  /** Every category's side in this plan (`budget_category_sides`). */
  sides: ReadonlyMap<string, Side>;
  /** Every line of the plan, in the order the screen shows them (the order is the caller's). At
   * most one `drobne` line; at most one line per category. A *Wydatki* or *Przychody* category
   * that is not a Drobne member has its own line (B1 gives every category one, AC26) unless it is
   * retired. A line of a category now *poza planem* may stay stored; it is never shown (AC12). */
  lines: readonly PlanLine[];
  /** The categories gathered into „Drobne wydatki” (`budget_drobne_members`), in the order the
   * expanded Drobne shows them. A member has no line of its own. */
  drobneMembers: readonly string[];
  /** Every item of the plan, suggestions included (they are left out here, AC8). */
  items: readonly PlanItem[];
  /** Items of the plan of `year − 1` (§4.8, AC30a): only their refunds falling in `year` count
   * here, as planned expenses (`refund-year.ts`); their payments and other refunds count nowhere in
   * this plan. Absent: none — no plan for `year − 1`, or none of its items has such a refund. The
   * loader passes at least every one that has. */
  previousPlanItems?: readonly PlanItem[];
  /** Every category a line, a member or a counted piece names. */
  categories: readonly PlanCategory[];
}

// ---- Building a plan (task B4a: prefill, refund rows, Drobne moves, the planning grid) ----

/** A line's prefill mode (`budget_lines.mode`, spec §4.7): `average` — every month the monthly
 * average; `last_year` — *jak w zeszłym roku*, each month the same month of the year before. */
export type LineMode = "average" | "last_year";

/** A *refundowana* line's settings (`budget_lines.refund_percent`, `budget_lines.refund_delay`,
 * spec §4.4). A line that is not refunded has none (`null`), as B1's `budget_lines_refund_set_check`
 * keeps both columns null then. */
export interface LineRefund {
  /** p: a whole number 0–100 (AC20). */
  percent: number;
  /** n: a whole number of months 0–6 (AC20). */
  delay: number;
}

/** One month of a line with its two hand-edit flags (`budget_line_months`, B1): what the refund
 * computation reads and the prefill writes. */
export interface PlanLineMonth extends LineMonth {
  /** `budget_line_months.edited`: the month's amount was hand-edited. */
  edited: boolean;
  /** `budget_line_months.refund_edited`: the month's refund was hand-edited — it keeps its value
   * when p, n or the amounts change (§4.4, AC19). */
  refundEdited: boolean;
}

/** A line of the previous year's plan as the prefill reads it (`budget_lines` with its months). */
export interface PreviousPlanLine extends PlanLine {
  /** `budget_lines.mode`. */
  mode: LineMode;
  /** `refund_percent` and `refund_delay` when `budget_lines.refunded`, else `null`. A `drobne` line
   * is never refunded (B1's `budget_lines_drobne_not_refunded_check`). */
  refund: LineRefund | null;
}

/** An item of the previous year's plan as the prefill copies it (AC48). */
export interface PreviousPlanItem extends PlanItem {
  /** `budget_items.name`, copied unchanged. */
  name: string;
}

/** The plan of year Y−1, when one exists, as the prefill of year Y reads it (§4.7). */
export interface PreviousPlan {
  /** Y−1. */
  year: number;
  /** Every line of that plan, its Drobne line among them when it has one. */
  lines: readonly PreviousPlanLine[];
  /** `budget_drobne_members` of that plan, in the order it shows them. */
  drobneMembers: readonly string[];
  /** Every item of that plan, with its payments and refunds. */
  items: readonly PreviousPlanItem[];
}

/** A category of year Y as the prefill reads it: its side in Y's plan (`budget_category_sides`). */
export interface PrefillCategory {
  /** `categories.id`. */
  id: string;
  /** Its side in the plan for Y. A *poza planem* category gets no line (AC12). */
  side: Side;
}
