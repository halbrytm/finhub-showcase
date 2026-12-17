import { polishPlural, type PolishForms } from "@shared/plural.ts";
import type { Side } from "@shared/budget/types.ts";
import type { PickerItem, SkipReason } from "./pin-outcome";

// The bulk drawer's two budget modes (E3, spec §4.5, §4.10; frames B8, B8b): which selected rows a
// bulk pin or a bulk one-off flag would skip and why, said before saving, and the toast after.
//
// This is a PREVIEW. The rule itself lives in the database (B3a `guard_budget_piece`, AGENTS.md
// „a rule whose violation must be impossible … lives in the database”): the write skips what the
// guard refuses at the moment of the write. The toast uses the flag RPC's reasons when supplied;
// otherwise preview reasons are named only while the counts agree. Pure and client-safe.

/** What the drawer is told about one selected row (`POST /transakcje/zbiorcza/budzet`). */
export interface BulkRowState {
  id: string;
  /** Unsigned grosze; the direction is its own field. */
  amountMinor: number;
  direction: "DBIT" | "CRDT";
  currency: string;
  /** The transaction has extra parts: a bulk write skips it whole (§4.5). */
  split: boolean;
  categoryId: string | null;
  /** `isOutsideTotals` of the row (excluded, own-transfer, paired, or a category that counts in no
   * total), as Miesiąc decides it. */
  outside: boolean;
  /** The calendar year of `transaction_date_resolved`: the plan whose sides decide (§11). */
  year: number;
  /** The item its whole (remainder) piece is pinned to, or `null`. */
  pinnedItemId: string | null;
  flagged: boolean;
}

/** What the drawer reads for a selection. */
export interface BulkBudgetData {
  rows: BulkRowState[];
  /** Every plan's sides by year (`budget_category_sides`), for the years the rows and items touch. */
  sides: Record<string, Record<string, Side>>;
  /** The items a pin can go to: of the rows' years, the next ones, and the previous ones' items with a
   * refund in those years (§4.10), suggestions included (listed apart, not pinnable). */
  items: PickerItem[];
}

export type BulkMode = "pin" | "flag";

/** Why a row is skipped, in the words of frame B8b's note (nrKBk); `bez planu` is this task's word
 * for a flag in a year with no plan (B3a BU015), which the note does not name. */
export type { SkipReason } from "./pin-outcome";

/** The order reasons are named in (frame B8b: „1 przypięta, 1 podzielona”). */
const REASON_ORDER: readonly SkipReason[] = [
  "przypieta", "podzielona", "bez_kategorii", "poza_planem", "poza_sumami", "bez_planu",
];

const REASON_FORMS: Readonly<Record<SkipReason, PolishForms>> = {
  przypieta: { one: "przypięta", few: "przypięte", many: "przypiętych" },
  podzielona: { one: "podzielona", few: "podzielone", many: "podzielonych" },
  bez_kategorii: { one: "bez kategorii", few: "bez kategorii", many: "bez kategorii" },
  poza_planem: { one: "poza planem", few: "poza planem", many: "poza planem" },
  poza_sumami: { one: "poza sumami", few: "poza sumami", many: "poza sumami" },
  bez_planu: { one: "z roku bez planu", few: "z roku bez planu", many: "z roku bez planu" },
};

export interface BulkPreview {
  /** The rows the write would pin (flag). */
  writable: number;
  /** Skipped rows by reason; reasons with none are absent. */
  skipped: Partial<Record<SkipReason, number>>;
  skippedTotal: number;
  /** Pin mode: writable rows now pinned to another item, which the pin moves (§4.10). */
  moved: number;
}

function sideOf(data: BulkBudgetData, year: number, categoryId: string): Side | null | "no-plan" {
  const plan = data.sides[String(year)];
  if (plan === undefined) return "no-plan";
  return plan[categoryId] ?? null;
}

/** One row's reason to be skipped, in the order the database checks (B3a: split first in the bulk
 * loop, then the other table, the category, outside totals, the plan and the side). `item` is the
 * chosen item in pin mode (`null` before one is chosen). */
function reasonOf(
  row: BulkRowState,
  mode: BulkMode,
  item: PickerItem | null,
  data: BulkBudgetData,
): SkipReason | null {
  if (row.split) return "podzielona";
  if (mode === "flag" && row.pinnedItemId !== null) return "przypieta";
  if (row.categoryId === null) return "bez_kategorii";
  if (row.outside) return "poza_sumami";
  let side = sideOf(data, row.year, row.categoryId);
  if (side === "no-plan") {
    if (mode === "flag") return "bez_planu";
    // A pin falls back to its item's plan (§11); before an item is chosen nothing is known yet.
    if (item === null) return null;
    side = sideOf(data, item.planYear, row.categoryId);
    if (side === "no-plan") return "poza_planem";
  }
  if (side === null || side === "poza_planem") return "poza_planem";
  return null;
}

export function previewBulk(data: BulkBudgetData, mode: BulkMode, item: PickerItem | null): BulkPreview {
  const skipped: Partial<Record<SkipReason, number>> = {};
  let writable = 0;
  let moved = 0;
  for (const row of data.rows) {
    const reason = reasonOf(row, mode, item, data);
    if (reason !== null) {
      skipped[reason] = (skipped[reason] ?? 0) + 1;
      continue;
    }
    writable += 1;
    if (mode === "pin" && item !== null && row.pinnedItemId !== null && row.pinnedItemId !== item.id) moved += 1;
  }
  return { writable, skipped, skippedTotal: data.rows.length - writable, moved };
}

/** Pin mode: how many of the rows the pin would write carry a one-off flag, which the database clears
 * with the pin (migration 20261024100000_budget_pins.sql, the delete from budget_one_offs; as the
 * single picker warns, audit F17). Counted like `moved`: only once an item is chosen, over the rows
 * the preview says are writable. */
export function clearedOneOffs(data: BulkBudgetData, item: PickerItem | null): number {
  if (item === null) return 0;
  return data.rows.filter((row) => row.flagged && reasonOf(row, "pin", item, data) === null).length;
}

/** `1 podzielona, 2 bez kategorii`. */
export function reasonList(skipped: Partial<Record<SkipReason, number>>): string {
  return REASON_ORDER.flatMap((reason) => {
    const count = skipped[reason];
    return count === undefined || count < 1 ? [] : [`${count} ${polishPlural(count, REASON_FORMS[reason])}`];
  }).join(", ");
}

const WILL_SKIP: PolishForms = { one: "zostanie pominięta", few: "zostaną pominięte", many: "zostanie pominiętych" };
const IS_SPLIT: PolishForms = { one: "jest podzielona", few: "są podzielone", many: "jest podzielonych" };

/** The warning before saving (frame B8 „Ostrzezenie”): every reason a row will be skipped, or
 * `null` when none will be. Split rows alone keep the frame's exact words. */
export function skipWarning(preview: BulkPreview, total: number, mode: BulkMode): string | null {
  if (preview.skippedTotal < 1) return null;
  const n = preview.skippedTotal;
  const split = preview.skipped.podzielona ?? 0;
  const verb = mode === "pin" ? "przypniesz" : "oznaczysz";
  if (split === n) {
    const theirs = n === 1 ? "Jej" : "Ich";
    return `${n} z ${total} ${polishPlural(n, IS_SPLIT)} — ${polishPlural(n, WILL_SKIP)}. ${theirs} części ${verb} na ekranie transakcji.`;
  }
  const base = `${n} z ${total} ${polishPlural(n, WILL_SKIP)}: ${reasonList(preview.skipped)}.`;
  return split > 0 ? `${base} Części podzielonych ${verb} na ekranie transakcji.` : base;
}

/** The pin mode's line about pins it moves (§4.10, note k1IvWB „przeniesie {n}”). */
export function movedNote(moved: number): string | null {
  return moved < 1 ? null : `Przeniesie ${moved} z innych pozycji`;
}

/** The pin mode's line about one-off flags the pin clears (audit F17; the single picker says
 * „Przypięcie zdejmie oznaczenie Jednorazowy”). The verb is the same for one and for many. */
export function oneOffClearedNote(cleared: number): string | null {
  return cleared < 1 ? null : `${cleared} straci oznaczenie Jednorazowy`;
}

/** The pin button: „Przypnij 3 do „Wakacje Chorwacja””. */
export function pinButtonLabel(writable: number, item: PickerItem | null): string {
  if (item === null) return "Wybierz pozycję";
  if (writable < 1) return "Nic do przypięcia";
  return `Przypnij ${writable} do „${item.name}”`;
}

/** The one-off button (note k1IvWB: „Oznacz N jako jednorazowe”). */
export function flagButtonLabel(writable: number): string {
  if (writable < 1) return "Nic do oznaczenia";
  return `Oznacz ${writable} jako ${writable === 1 ? "jednorazową" : "jednorazowe"}`;
}

/** The toast's reasons (frame B8b `AwIJr`, /pm-cpo 2026-10-28): one reason is its word alone, „(podzielona)”; two or
 * more carry their counts, „(1 przypięta, 1 podzielona)”. */
function toastReasons(skipped: Partial<Record<SkipReason, number>>): string {
  const present = REASON_ORDER.filter((reason) => (skipped[reason] ?? 0) >= 1);
  if (present.length !== 1) return reasonList(skipped);
  const reason = present[0] as SkipReason;
  return polishPlural(skipped[reason] as number, REASON_FORMS[reason]);
}

/** The existing toast copy: prefer write-time reasons; preview reasons/moves require agreeing
 * counts. If the reasons do not account for every skip, show the skipped count alone. */
export function bulkToast(input: {
  mode: BulkMode;
  itemName: string | null;
  written: number;
  skipped: number;
  skippedReasons?: Partial<Record<SkipReason, number>>;
  preview: BulkPreview;
}): string {
  const { mode, written, skipped, preview } = input;
  const agrees = skipped === preview.skippedTotal;
  const head =
    mode === "pin"
      ? `Przypięto ${written} do „${input.itemName ?? ""}”.`
      : `Oznaczono ${written} jako ${written === 1 ? "jednorazową" : "jednorazowe"}.`;
  const parts = [head];
  // Prefer the flag RPC's reasons, including a row split after the preview. Unknown reasons
  // (e.g. a deleted transaction) keep the existing count-only fallback.
  const reasons = input.skippedReasons ?? (agrees ? preview.skipped : undefined);
  const reasonsComplete = reasons !== undefined && Object.values(reasons).reduce((sum, count) => sum + count, 0) === skipped;
  if (skipped > 0) parts.push(reasonsComplete ? `Pominięto ${skipped} (${toastReasons(reasons)}).` : `Pominięto ${skipped}.`);
  if (mode === "pin" && agrees && preview.moved > 0) parts.push(`Przeniesiono ${preview.moved} z innych pozycji.`);
  return parts.join(" ");
}
