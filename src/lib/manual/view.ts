import { warsawDate } from "@shared/calendar.ts";
import { isManualStale } from "@shared/manual/balances.ts";
import { formatBalance, manualDayLabel } from "@/lib/home/view";
import { formatFullDay } from "@shared/manual/entries.ts";
import type { ManualEntryStateRecord, ManualItemRecord } from "./data";
import { MANUAL_GROUPS, amountLabel, type ManualEntryView, type ManualGroup } from "./form";

// From the manual items to what the "Aktualizacja salda" screens and Więcej's row draw (manual-balances
// spec §4.1, §4.2). Money is formatted here, on the server; the stale rule is `isManualStale`, the
// same one Home uses.

/** The order of the groups on „Aktualizacja salda" (AC24). */
const LIST_ORDER: readonly ManualGroup[] = ["zobowiazania", "oszczednosci", "konta"];

const groupTitle = (group: ManualGroup) => MANUAL_GROUPS.find((entry) => entry.key === group)!.label;

const currentOf = (item: ManualItemRecord) => item.entries[0] ?? null;

export interface ManualListItemView {
  id: string;
  name: string;
  /** `412 300,00 zł`, or `—` with no balance. */
  amount: string;
  /** `stan na 31.08`, or `null` with no balance. */
  asOf: string | null;
  stale: boolean;
}

export interface ManualListGroupView {
  key: ManualGroup;
  title: string;
  items: ManualListItemView[];
}

/**
 * AC24, AC15: active items by group, a group without any left out; stale first, then by current balance, largest
 * first (owner 2026-11-19 user test, #267; amounts are unsigned, so a loan sorts by its size). Equal balances, and
 * items with no entry yet (last), keep creation order.
 */
export function buildManualList(items: readonly ManualItemRecord[], now: Date): ManualListGroupView[] {
  const groups: ManualListGroupView[] = [];
  for (const key of LIST_ORDER) {
    const members = items
      .filter((item) => item.item_group === key)
      .map((item) => ({ item, current: currentOf(item), stale: isManualStale(currentOf(item)?.as_of ?? null, now) }));
    if (members.length === 0) continue;
    // Array.prototype.sort is stable: creation order holds among equal balances and among items with no entry.
    members.sort((a, b) =>
      Number(b.stale) - Number(a.stale) || (b.current?.amount_minor ?? -1) - (a.current?.amount_minor ?? -1));
    const views = members.map(({ item, current, stale }): ManualListItemView => ({
      id: item.id,
      name: item.name,
      amount: current === null ? "—" : formatBalance(current.amount_minor, "PLN"),
      asOf: current === null ? null : `stan na ${manualDayLabel(current.as_of)}`,
      stale,
    }));
    groups.push({ key, title: groupTitle(key), items: views });
  }
  return groups;
}

/** AC23: Więcej's subtitle: the names, then „ · N do aktualizacji" when N > 0. */
export function manualSummaryLine(items: readonly ManualItemRecord[], now: Date): string {
  if (items.length === 0) return "brak pozycji";
  const names = items.map((item) => item.name).join(", ");
  const stale = items.filter((item) => isManualStale(currentOf(item)?.as_of ?? null, now)).length;
  return stale > 0 ? `${names} · ${stale} do aktualizacji` : names;
}

export interface ManualHistoryRowView extends ManualEntryView {
  author: string;
}

const entryView = (entry: ManualEntryStateRecord): ManualEntryView => ({
  asOf: entry.as_of,
  date: formatFullDay(entry.as_of),
  amountMinor: entry.amount_minor,
  amount: formatBalance(entry.amount_minor, "PLN"),
  note: entry.note,
});

export interface ManualItemScreenView {
  id: string;
  name: string;
  group: ManualGroup;
  groupTitle: string;
  /** AC7. */
  amountLabel: string;
  /** The day the form opens, in Warsaw (supersedes AC6, owner 2026-10-31). */
  defaultDate: string;
  /** The current balance in grosze (AC12) and its `d.mm`, `null` with no balance (AC26). */
  currentMinor: number | null;
  currentDay: string | null;
  /** AC13: newest „Stan na" first, at most 12. */
  history: ManualHistoryRowView[];
  /** ED6: every entry of the item, not only the listed ones, newest first. */
  entries: ManualEntryView[];
}

export function buildItemScreen(
  item: ManualItemRecord,
  now: Date,
  entries: readonly ManualEntryStateRecord[] = item.entries,
): ManualItemScreenView {
  const current = currentOf(item);
  return {
    id: item.id,
    name: item.name,
    group: item.item_group,
    groupTitle: groupTitle(item.item_group),
    amountLabel: amountLabel(item.item_group),
    defaultDate: warsawDate(now),
    currentMinor: current?.amount_minor ?? null,
    currentDay: current === null ? null : manualDayLabel(current.as_of),
    history: item.entries.map((entry) => ({
      ...entryView(entry),
      author: entry.author,
    })),
    entries: entries.map(entryView),
  };
}
