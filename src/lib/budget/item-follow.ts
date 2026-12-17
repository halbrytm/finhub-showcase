import { formatAmountInput, parseAmountMinor } from "@shared/cash/entry.ts";
import type { AmountRow } from "./item-form";

// The item form beside the grid (task E5 round 2; frame W5 `WRJHd`, note `mvSRR`: „Siatka zostaje
// widoczna”). W5 is not modal: while it is open on an item, the same item's payment cells can change
// in the grid — typed, dragged, undone — or arrive changed from the server. The form sends the whole
// item, so a save made with the payments it opened with would put back what the grid just wrote. The
// form therefore follows the item: whenever the item's saved amounts change, every month the member
// has not changed in the form takes the new amounts into its rows at once (the form shows what the
// save will send). A month changed both in the form and meanwhile in the grid is not guessed at: the
// save is refused, that month's rows are reloaded with the item's amounts, and the form says so
// (`STALE_AMOUNTS`), so the member sees both and saves again. Whether it is a conflict is decided at
// „Zapisz”, not when the grid changed (/pm-cpo, round 4): a month the grid changed and then changed
// back, so that its saved amounts are again what the form last took in, is no conflict, and the save
// sends what was typed. Pure: no I/O, no React.
//
// A month is compared as a whole: its rows' amounts as a sorted list (two payments in one month are
// allowed, §4.10), so an added, removed or retyped row of the month is a change of the month. A row
// whose amount does not read is a change the member made.

/** One saved payment or refund of the item, as the form compares them. A payment's `yearOffset` is 0. */
export interface SavedAmount {
  month: number;
  yearOffset: 0 | 1;
  amountMinor: number;
}

export interface SavedAmounts {
  payments: SavedAmount[];
  refunds: SavedAmount[];
}

export interface FormAmounts {
  payments: AmountRow[];
  refunds: AmountRow[];
}

type List = keyof FormAmounts;

/** A month of one list: `payments:0-2` (February of the plan's year), `refunds:1-1` (next January). */
export type MonthKey = string;

/** A month changed in the form and in the grid, with the saved amounts the form had taken in before the
 * grid first changed it (`baseline`): the amounts a later undo in the grid brings back. */
export interface Conflict {
  key: MonthKey;
  baseline: number[];
}

/** Why a save was refused and its month reloaded (/pm-cpo, round 3). */
export const STALE_AMOUNTS = "Kwoty tej pozycji zmieniły się w siatce. Wczytano zapisane — sprawdź i zapisz jeszcze raz.";

export function savedAmountsOf(item: {
  payments: readonly { month: number; amountMinor: number }[];
  refunds: readonly { month: number; amountMinor: number; yearOffset: 0 | 1 }[];
}): SavedAmounts {
  return {
    payments: item.payments.map((payment) => ({ month: payment.month, yearOffset: 0, amountMinor: payment.amountMinor })),
    refunds: item.refunds.map((refund) => ({ month: refund.month, yearOffset: refund.yearOffset, amountMinor: refund.amountMinor })),
  };
}

const monthOf = (yearOffset: number, month: number) => `${yearOffset}-${month}`;

function amountsAt(saved: readonly SavedAmount[], month: string): number[] {
  return saved.filter((entry) => monthOf(entry.yearOffset, entry.month) === month)
    .map((entry) => entry.amountMinor).sort((a, b) => a - b);
}

/** The month's rows as amounts, or `null` when one of them does not read. */
function typedAt(rows: readonly AmountRow[], month: string): number[] | null {
  const amounts: number[] = [];
  for (const row of rows) {
    if (monthOf(row.yearOffset, row.month) !== month) continue;
    const parsed = parseAmountMinor(row.text);
    if (!parsed.ok) return null;
    amounts.push(parsed.minor);
  }
  return amounts.sort((a, b) => a - b);
}

const same = (a: readonly number[] | null, b: readonly number[]) =>
  a !== null && a.length === b.length && a.every((value, index) => value === b[index]);

function monthsOf(...lists: readonly (readonly SavedAmount[])[]): string[] {
  return [...new Set(lists.flatMap((list) => list.map((entry) => monthOf(entry.yearOffset, entry.month))))];
}

/** The month's rows replaced by one row per saved amount, where the month's first row was; a month
 * the rows did not have goes before the first later month, as the form opens an item (B3's order). */
function replaceAt(rows: readonly AmountRow[], month: string, saved: readonly SavedAmount[], newKey: () => string): AmountRow[] {
  const entries = saved.filter((entry) => monthOf(entry.yearOffset, entry.month) === month);
  const fresh: AmountRow[] = entries.map((entry) => ({
    key: newKey(), month: entry.month, yearOffset: entry.yearOffset, text: formatAmountInput(entry.amountMinor),
  }));
  const at = rows.findIndex((row) => monthOf(row.yearOffset, row.month) === month);
  const rest = rows.filter((row) => monthOf(row.yearOffset, row.month) !== month);
  // `at` is the month's first row, so every row before it is in `rest`, in the same places.
  if (at >= 0) return [...rest.slice(0, at), ...fresh, ...rest.slice(at)];
  const [yearOffset, monthNumber] = month.split("-").map(Number) as [number, number];
  const later = rest.findIndex((row) => row.yearOffset > yearOffset || (row.yearOffset === yearOffset && row.month > monthNumber));
  return later < 0 ? [...rest, ...fresh] : [...rest.slice(0, later), ...fresh, ...rest.slice(later)];
}

/**
 * The form's rows after the item's saved amounts went from `before` to `after`: each month whose saved
 * amounts changed takes them where the form still has `before`'s (or already has `after`'s); where the
 * member changed the month in the form too, the rows stay as typed and the month is returned in
 * `conflicts`, for the save to decide on (`reloadConflicts`).
 */
export function followSaved(
  before: SavedAmounts, after: SavedAmounts, rows: FormAmounts, newKey: () => string,
): FormAmounts & { conflicts: Conflict[] } {
  const conflicts: Conflict[] = [];
  const next: FormAmounts = { payments: rows.payments, refunds: rows.refunds };
  for (const list of ["payments", "refunds"] as const) {
    for (const month of monthsOf(before[list], after[list])) {
      const was = amountsAt(before[list], month);
      const now = amountsAt(after[list], month);
      if (same(was, now)) continue;
      const typed = typedAt(next[list], month);
      if (same(typed, now)) continue;
      if (same(typed, was)) next[list] = replaceAt(next[list], month, after[list], newKey);
      else conflicts.push({ key: `${list}:${month}`, baseline: was });
    }
  }
  return { ...next, conflicts };
}

/** The conflicts with one entry per month: the first, whose baseline is the earliest. */
export function mergeConflicts(known: readonly Conflict[], added: readonly Conflict[]): Conflict[] {
  const merged = [...known];
  for (const conflict of added) if (!merged.some((entry) => entry.key === conflict.key)) merged.push(conflict);
  return merged;
}

/**
 * Before a save: the months still in conflict — changed in the form and in the grid, the item's saved
 * amounts for the month not what the form last took in (`baseline`; the grid change undone is no
 * conflict) and not what the form has — and the rows with those months reloaded from `saved`. No
 * conflict left: `stale` is empty and the rows are as they were.
 */
export function reloadConflicts(
  saved: SavedAmounts, rows: FormAmounts, conflicts: readonly Conflict[], newKey: () => string,
): FormAmounts & { stale: MonthKey[] } {
  const next: FormAmounts = { payments: rows.payments, refunds: rows.refunds };
  const stale: MonthKey[] = [];
  for (const { key, baseline } of mergeConflicts([], conflicts)) {
    const [list, month] = key.split(":") as [List, string];
    if (same(amountsAt(saved[list], month), baseline)) continue;
    if (same(typedAt(next[list], month), amountsAt(saved[list], month))) continue;
    next[list] = replaceAt(next[list], month, saved[list], newKey);
    stale.push(key);
  }
  return { ...next, stale };
}

/** Whether two snapshots of the item's saved amounts are the same, in any order. */
export function sameSaved(a: SavedAmounts, b: SavedAmounts): boolean {
  for (const list of ["payments", "refunds"] as const) {
    if (a[list].length !== b[list].length) return false;
    for (const month of monthsOf(a[list], b[list])) {
      if (!same(amountsAt(a[list], month), amountsAt(b[list], month))) return false;
    }
  }
  return true;
}
