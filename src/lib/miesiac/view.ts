import { shiftMonth, warsawDate } from "@shared/calendar.ts";
import {
  closingEligibility,
  monthChecklist,
  monthKind,
  type ChecklistConnection,
  type MonthChecklistItemKey as SharedMonthChecklistItemKey,
  type ChecklistItemKey,
  type ClosingEligibility,
  type MonthKind,
} from "@shared/month/checklist.ts";
import {
  bankDataNote,
  bankDataTitle,
  inMonth,
  monthGenitive,
  monthNominative,
  periodLine,
  type PeriodKind,
} from "@shared/month/labels.ts";
import { isMixedCurrencies } from "@shared/month/net.ts";
import {
  computeMonthSummary,
  type ExpenseLine,
  type ExpenseRestMember,
  type IncomeLine,
  type MonthRow,
} from "@shared/month/summary.ts";
import {
  CURRENCY_SEPARATOR,
  MINUS_SIGN,
  currencySymbol,
  formatMagnitude,
  formatNet,
} from "@shared/money.ts";
import { polishPlural, transactionCount } from "@shared/plural.ts";
import { NO_FILTERS, isUncategorised, type ListRow } from "@shared/transactions/filter.ts";
import { UNCATEGORISED_NAME, UNKNOWN_CATEGORY_NAME } from "@shared/transactions/group.ts";
import { expandSplits } from "@shared/transactions/split.ts";
import { toColorGroup, type ColorGroup } from "@/components/category-drawer/colours";
import { MONTH_PARAM } from "@/lib/selected-month";
import { RANGE_PARAM, serialiseListQuery } from "@/lib/transakcje/query";
import { BASE_CURRENCY, buildRowsById, type RowView } from "@/lib/transakcje/view";
import type { MissingItem } from "@/lib/month-lock/outcome";
import type { UploadedAccountView } from "@/lib/sosna/accounts";
import type { ManualItemLatest, MiesiacData } from "./data";

// The step from what the server holds to what the Miesiąc screen draws (spec §4.7). Every figure
// is computed by the pure rules in `_shared/month/` (`computeMonthSummary`, the checklist); this
// file only picks them up, words them and orders what is drawn. No rule is written twice.

/** How many uncategorised rows the past-month list shows before "+ n kolejne ›" (§4.7). */
export const UNCATEGORISED_PREVIEW = 4;

/** The anchor the checklist's uncategorised item points at: the list further down the screen. */
export const UNCATEGORISED_ANCHOR = "bez-kategorii";

/** One category of "Skąd" or "Gdzie": a dot or a segment in the category's group colour (AC46). */
export interface FigureLine {
  /** A React key: the category's id, `uncategorised`, or `rest`. */
  key: string;
  name: string;
  /** The category's colour group (§6.4). Never a rank: the first line of a chart is not green
   * because it is first. */
  group: ColorGroup;
  /** The bar segment's weight: the category's net in grosze, unsigned. Layout only, the browser
   * divides it; no figure is drawn from it. */
  weight: number;
  /** Under the name: "2 transakcje" in Skąd, "39% wydatków" in Gdzie. */
  detail: string;
  /** The category's net: `+11 200,00 zł`, `−1 842,60 zł`. */
  amount: string;
  /** Under the amount: the share in Skąd, the change against the previous month in Gdzie. `null`
   * when the previous month has no rows that count, and nothing is compared (§6.5). */
  aside: string | null;
  /** Where tapping the line goes: Transakcje for this month filtered by the category (`bez=1` for
   * the uncategorised line, wherever it sits). `null` for "Pozostałe", which expands instead (#95). */
  href: string | null;
  /** "Pozostałe" only: the categories it stands for, in list order, each a line of its own with an
   * `href`; they are not bar segments. `null` for every other line. */
  members: FigureLine[] | null;
}

export interface FigureSection {
  /** The big figure: `+12 400,00 zł` for Skąd, `4 753,00 zł` (a magnitude) for Gdzie. */
  total: string;
  /** Under it: `przychody we wrześniu · +600,00 zł vs sierpień`. */
  caption: string;
  lines: FigureLine[];
  /** Gdzie's note under the list; `null` when there is nothing to say. */
  footnote: string | null;
}

export interface BalanceView {
  /** `za wrzesień`. */
  note: string;
  /** Zostaje: `+7 647,00 zł`. */
  remainder: string;
  /** Zostaje is below zero: the hero is not drawn in the accent green. */
  remainderNegative: boolean;
  income: string;
  expenses: string;
}

/** The three sections, or the fact that there are none: the month's counted rows are not all in
 * one currency, the sum has no defined value (the spec has no rule for one), and `net.ts` says so
 * instead of guessing. */
export type FiguresView =
  | { available: true; balance: BalanceView; income: FigureSection; expenses: FigureSection }
  | { available: false };

export interface UncategorisedView {
  count: number;
  /** `8 transakcji bez kategorii`. */
  countLabel: string;
  /** Transakcje for this month with Bez kategorii on. */
  href: string;
  /** The newest few, drawn with a badge that opens the category drawer. */
  preview: RowView[];
  /** `+ 4 kolejne ›`, or `null` when `preview` already holds them all. */
  moreLabel: string | null;
}

/** The checklist's items: every key `_shared/month/checklist.ts` (`monthChecklist`) knows. */
export type MonthChecklistItemKey = SharedMonthChecklistItemKey;

export interface ChecklistItemView {
  key: MonthChecklistItemKey;
  complete: boolean;
  title: string;
  /** The second line; `null` for a ticked item that has nothing to add. */
  note: string | null;
  /** Where tapping the item goes; `null` when it goes nowhere. */
  href: string | null;
}

export interface MiesiacView {
  month: string;
  kind: PeriodKind;
  /** `do dziś · 1–29 września, miesiąc w toku`. */
  periodLine: string;
  /** The screen's address as the month switcher and the drawer's provider know it, `miesiac=…`. */
  query: string;
  /** `we wrześniu`: for the current month's link. */
  inMonth: string;
  uncategorised: UncategorisedView;
  /** The closing checklist: a past open month only. */
  checklist: ChecklistItemView[] | null;
  figures: FiguresView;
  /** `Zamknij sierpień`: when the month may be closed at all; `null` otherwise (§4.7, AC35). */
  closeLabel: string | null;
  /** What closing does, for a month that may be closed; `null` otherwise. */
  closing: ClosingView | null;
  /** `Odblokuj sierpień`: for a closed month; `null` otherwise (§4.7). */
  unlockLabel: string | null;
  /** The month's padlock for the drawer provider's unlock sheet and tooltip: `null` when the month
   * is not closed. */
  lock: { month: string; name: string } | null;
  /** `Miesiąc zamknięty 3.10 · Ewa`: for a closed month; `null` otherwise (soft close, AC6). */
  closedLine: string | null;
  /** `Zmieniono po zamknięciu: 3` and the Transakcje address that lists exactly those; `null`
   * unless the month is closed and something changed after it (AC7, AC8). */
  changed: { label: string; href: string } | null;
}

/** Whether closing goes through at once (AC33) or asks first, and what it would ask about (AC34). */
export interface ClosingView {
  /** The month's name in the nominative, `sierpień`: for the confirmation sheet's title. */
  name: string;
  closeAtOnce: boolean;
  /** The checklist items that are not ticked, in checklist order; empty when `closeAtOnce`. */
  missing: MissingItem[];
}

function formatPercent(percent: number): string {
  if (percent > 0) return `+${percent}%`;
  if (percent < 0) return `${MINUS_SIGN}${-percent}%`;
  return "0%";
}

/** `1 962,60 zł`: a magnitude, no sign. */
function magnitude(minor: number): string {
  return `${formatMagnitude(minor)}${CURRENCY_SEPARATOR}${currencySymbol(BASE_CURRENCY)}`;
}

/** The change against the previous month, as Gdzie writes it: `+312,40 zł · +20%`; the percent is
 * left out when the previous net was 0 or of the opposite sign (§6.5). */
function changeText(changeMinor: number, changePercent: number | null): string {
  const amount = formatNet(changeMinor, BASE_CURRENCY);
  return changePercent === null ? amount : `${amount} · ${formatPercent(changePercent)}`;
}

export function buildMiesiac(data: MiesiacData, month: string, now: Date): MiesiacView {
  const kind = monthKind({ month, now, closed: data.closed });
  // `resolveMonth` never lets an address name a month after the current one.
  if (kind === "future") throw new Error(`miesiac: ${month} is after the current month`);

  const previousMonth = shiftMonth(month, -1);
  const names = new Map(data.month.categories.map((category) => [category.id, category.name]));
  const groups = new Map(data.month.categories.map((category) => [category.id, category.colorGroup]));
  const nameOf = (categoryId: string | null): string =>
    categoryId === null ? UNCATEGORISED_NAME : (names.get(categoryId) ?? UNKNOWN_CATEGORY_NAME);

  // One row per part of a split transaction, each in its own category (split spec AC18), for both
  // the month and the month it is compared with.
  const toMonthRows = (rows: readonly ListRow[]): MonthRow[] =>
    expandSplits(rows).map((row) => ({
      amountMinor: row.amountMinor,
      currency: row.currency,
      direction: row.direction,
      categoryId: row.categoryId,
      categoryIsOwnTransfer: row.categoryIsOwnTransfer,
      categoryOutsideTotals: row.categoryOutsideTotals,
      excludedFromTotals: row.excludedFromTotals,
      paired: row.paired,
      colorGroup: row.categoryId === null ? null : (groups.get(row.categoryId) ?? null),
    }));

  // ---- the uncategorised rows: the same rule as the chip and the checklist (§6.5) ----
  const uncategorisedRows = data.month.rows.filter(isUncategorised);
  const uncategorisedCount = uncategorisedRows.length;
  const previewIds = new Set(uncategorisedRows.slice(0, UNCATEGORISED_PREVIEW).map((row) => row.id));
  const preview = buildRowsById(data.month, previewIds);
  const remaining = uncategorisedCount - preview.length;
  const uncategorised: UncategorisedView = {
    count: uncategorisedCount,
    countLabel: `${transactionCount(uncategorisedCount)} bez kategorii`,
    href: `/transakcje?${serialiseListQuery({
      month,
      filters: { ...NO_FILTERS, uncategorised: true },
      sort: "chronologicznie",
      oneMonth: true,
    }).toString()}`,
    preview,
    moreLabel:
      remaining > 0
        ? `+ ${remaining} ${polishPlural(remaining, { one: "kolejna", few: "kolejne", many: "kolejnych" })} ›`
        : null,
  };

  // ---- the checklist, and whether the month may be closed ----
  const checklist = buildChecklist({
    connections: data.connections,
    uncategorisedCount,
    pendingHoldCount: data.month.pendingIds.length,
    manualItems: data.manualItems,
    uploadedAccounts: data.uploadedAccounts,
    gapCount: data.gapCount,
    month,
    now,
  });
  const eligibility = closingEligibilityOf(kind, checklist);

  // ---- Bilans, Skąd, Gdzie ----
  const summary = computeMonthSummary({
    currency: BASE_CURRENCY,
    rows: toMonthRows(data.month.rows),
    previousRows: toMonthRows(data.previous.rows),
    categoryName: (categoryId) => names.get(categoryId),
  });

  let figures: FiguresView = { available: false };
  if (!isMixedCurrencies(summary)) {
    // "No comparison at all when the previous month has no rows that count" (§6.5, decided by the
    // owner 2026-10-01): every `compared` below is false then.
    const compared = summary.hasPrevious;
    const groupOf = (categoryId: string | null, slug: string | null): ColorGroup =>
      categoryId === null ? "nieskat" : toColorGroup(slug);

    // Transakcje for this month, default view, one category (AC2); the uncategorised line uses the
    // existing `bez=1` filter (AC3), as `uncategorised.href` above does.
    const categoryHref = (categoryId: string | null): string =>
      `/transakcje?${serialiseListQuery({
        month,
        filters:
          categoryId === null
            ? { ...NO_FILTERS, uncategorised: true }
            : { ...NO_FILTERS, categories: [categoryId] },
        sort: "chronologicznie",
        oneMonth: true,
      }).toString()}`;

    const incomeLine = (line: IncomeLine): FigureLine => ({
      key: line.categoryId ?? "uncategorised",
      name: nameOf(line.categoryId),
      group: groupOf(line.categoryId, line.colorGroup),
      weight: line.netMinor,
      detail: line.countLabel,
      amount: formatNet(line.netMinor, BASE_CURRENCY),
      aside: `${line.sharePercent}%`,
      href: categoryHref(line.categoryId),
      members: null,
    });
    const expenseLine = (line: ExpenseLine): FigureLine => ({
      key: line.categoryId ?? "uncategorised",
      name: nameOf(line.categoryId),
      group: groupOf(line.categoryId, line.colorGroup),
      weight: -line.netMinor,
      detail: `${line.sharePercent}% wydatków`,
      amount: formatNet(line.netMinor, BASE_CURRENCY),
      aside: compared ? changeText(line.changeMinor, line.changePercent) : null,
      href: categoryHref(line.categoryId),
      members: null,
    });
    // An expanded line of "Pozostałe": no change line, the frame drops it (§4.3).
    const memberLine = (member: ExpenseRestMember): FigureLine => ({
      key: member.categoryId ?? "uncategorised",
      name: nameOf(member.categoryId),
      group: groupOf(member.categoryId, member.colorGroup),
      weight: -member.netMinor,
      detail: `${member.sharePercent}% wydatków`,
      amount: formatNet(member.netMinor, BASE_CURRENCY),
      aside: null,
      href: categoryHref(member.categoryId),
      members: null,
    });

    const expenseLines = summary.expenses.lines.map(expenseLine);
    const { rest } = summary.expenses;
    if (rest !== null) {
      expenseLines.push({
        key: "rest",
        // The owner's wording, 2026-10-01: "Pozostałe kategorie (k)", no plural forms.
        name: `Pozostałe kategorie (${rest.categoryCount})`,
        group: "neutral",
        weight: -rest.netMinor,
        detail: `${rest.sharePercent}% wydatków`,
        amount: formatNet(rest.netMinor, BASE_CURRENCY),
        aside: compared ? changeText(rest.changeMinor, rest.changePercent) : null,
        href: null,
        members: rest.members.map(memberLine),
      });
    }

    const comparedWith = compared ? ` vs ${monthNominative(previousMonth)}` : "";
    const expensesChange = compared
      ? ` · ${formatNet(summary.expenses.changeMinor, BASE_CURRENCY)}${
          summary.expenses.changePercent === null
            ? ""
            : ` (${formatPercent(summary.expenses.changePercent)})`
        }`
      : "";
    const incomeChange = compared
      ? ` · ${formatNet(summary.income.changeMinor, BASE_CURRENCY)}`
      : "";

    const top = summary.expenses.topCategory;
    const footnoteParts: string[] = [];
    if (compared) footnoteParts.push(`Zmiana liczona do ${monthGenitive(previousMonth)}.`);
    if (top !== null) {
      footnoteParts.push(
        `${nameOf(top.categoryId)}: brutto ${magnitude(top.grossMinor)}, zwroty ${formatNet(top.returnsMinor, BASE_CURRENCY)}.`,
      );
    }

    figures = {
      available: true,
      balance: {
        note: `za ${monthNominative(month)}`,
        remainder: formatNet(summary.balance.remainderMinor, BASE_CURRENCY),
        remainderNegative: summary.balance.remainderMinor < 0,
        income: formatNet(summary.balance.incomeMinor, BASE_CURRENCY),
        expenses: formatNet(summary.balance.expensesMinor, BASE_CURRENCY),
      },
      income: {
        total: formatNet(summary.income.totalMinor, BASE_CURRENCY),
        caption: `przychody ${inMonth(month)}${incomeChange}${comparedWith}`,
        lines: summary.income.lines.map(incomeLine),
        footnote: null,
      },
      expenses: {
        total: magnitude(summary.expenses.totalMinor),
        caption: `wydatki ${inMonth(month)}${expensesChange}${comparedWith}`,
        lines: expenseLines,
        footnote: footnoteParts.length === 0 ? null : footnoteParts.join(" "),
      },
    };
  }

  return {
    month,
    kind,
    periodLine: periodLine({ month, kind, today: warsawDate(now) }),
    // The provider's address: one month (`zakres=miesiac`), so „Wszystkie bez kategorii" and the bulk
    // drawer stay in this month — since the list became a stream (task 3a), the month alone no longer
    // bounds them.
    query: new URLSearchParams({ [MONTH_PARAM]: month, [RANGE_PARAM]: "miesiac" }).toString(),
    inMonth: inMonth(month),
    uncategorised,
    checklist: kind === "past-open" ? checklist : null,
    figures,
    closeLabel: eligibility.mayClose ? `Zamknij ${monthNominative(month)}` : null,
    closing: eligibility.mayClose
      ? {
          name: monthNominative(month),
          closeAtOnce: eligibility.closeAtOnce,
          missing: missingItems(checklist),
        }
      : null,
    unlockLabel: kind === "past-closed" ? `Odblokuj ${monthNominative(month)}` : null,
    lock: kind === "past-closed" ? { month, name: monthNominative(month) } : null,
    closedLine:
      kind === "past-closed" && data.closure
        ? `Miesiąc zamknięty ${data.closure.closedOn} · ${data.closure.closedBy}`
        : null,
    changed:
      kind === "past-closed" && (data.changedCount ?? 0) > 0
        ? {
            label: `Zmieniono po zamknięciu: ${data.changedCount}`,
            href: `/transakcje?${serialiseListQuery({
              month,
              filters: NO_FILTERS,
              sort: "chronologicznie",
              oneMonth: true,
              changed: true,
            }).toString()}`,
          }
        : null,
  };
}

/**
 * The closing checklist of §4.7 as the screen draws it: "Dane z banków do {last day}" with the
 * line under it, and "{N} transakcji bez kategorii". The ticks are `_shared/month/checklist.ts`'s
 * (AC31); job 5 adds a third, the month's pending holds (AC15); the Server Action that closes a month builds the very same list again from what it
 * reads itself, so a screen that is out of date cannot close a month on stale ticks.
 */
export function buildChecklist(input: {
  connections: readonly ChecklistConnection[];
  uncategorisedCount: number;
  /** The month's card holds that are still pending (job 5, AC15). */
  pendingHoldCount: number;
  /** The active manual items with their newest entry (AC19). */
  manualItems: readonly ManualItemLatest[];
  /** The uploaded accounts with their "dane do" (sosna spec AC37). */
  uploadedAccounts?: readonly UploadedAccountView[];
  /** The month's own-transfer gaps (sosna spec AC36); absent reads as 0. */
  gapCount?: number;
  month: string;
  now: Date;
}): ChecklistItemView[] {
  const { connections, uncategorisedCount, pendingHoldCount, manualItems, month, now } = input;
  // Which items there are, in which order, and which are ticked: `monthChecklist` (#150 P4 round 2),
  // the same function the scheduled check's „gotowy do zamknięcia” reads. This only words them.
  const entries = monthChecklist({
    connections,
    month,
    uncategorisedCount,
    pendingHoldCount,
    manualItems,
    uploadedAccounts: input.uploadedAccounts ?? [],
    gapCount: input.gapCount ?? 0,
  });
  return entries.map((entry): ChecklistItemView => {
    switch (entry.key) {
      case "bank-data":
        return {
          key: entry.key,
          complete: entry.complete,
          title: bankDataTitle(month),
          note: bankDataNote({ connections, month, now }),
          href: null,
        };
      case "uncategorised":
        return {
          key: entry.key,
          complete: entry.complete,
          title: `${transactionCount(entry.count)} bez kategorii`,
          note: entry.complete ? null : "lista niżej — przypisz z tego ekranu",
          href: entry.complete ? null : `#${UNCATEGORISED_ANCHOR}`,
        };
      case "pending-holds":
        return {
          key: entry.key,
          complete: entry.complete,
          title: pendingHoldsTitle(entry.count),
          note: null,
          href: null,
        };
      case "manual-stale":
        return {
          key: entry.key,
          complete: entry.complete,
          title: `Stany ręczne nieaktualne: ${entry.staleNames.length}`,
          note: entry.staleNames.length === 0 ? null : entry.staleNames.join(", "),
          href: null,
        };
      // Sosna spec §4.6: one item per uploaded account, then the month's gaps.
      case "upload-data":
        return {
          key: entry.key,
          complete: entry.complete,
          title: `${entry.name}: dane do ${Number(entry.dataThrough.slice(8, 10))}.${entry.dataThrough.slice(5, 7)}`,
          note: entry.complete ? null : `wgraj plik za ${monthNominative(month)}`,
          // F14 (audit 2026-10-29): the Sosna card on Połączenia, as the savings screen links it.
          href: entry.complete ? null : "/wiecej/polaczenia#sosna",
        };
      case "gaps":
        return {
          key: entry.key,
          complete: entry.complete,
          title: `Przelewy własne bez drugiej strony: ${entry.count}`,
          note: null,
          href:
            entry.count === 0
              ? null
              : `/transakcje?${serialiseListQuery({
                  month,
                  filters: NO_FILTERS,
                  sort: "chronologicznie",
                  oneMonth: true,
                  gaps: true,
                }).toString()}`,
        };
    }
  });
}

/** "1 płatność oczekuje na zaksięgowanie", "2 płatności oczekują …", "5 płatności oczekuje …": the
 * spec's literal "{N} płatności oczekuje" is ungrammatical for 1 and 2–4 (/cto's reading). */
export function pendingHoldsTitle(count: number): string {
  const noun = polishPlural(count, { one: "płatność", few: "płatności", many: "płatności" });
  const verb = polishPlural(count, { one: "oczekuje", few: "oczekują", many: "oczekuje" });
  return `${count} ${noun} ${verb} na zaksięgowanie`;
}

/** Whether a month of this kind may be closed, and if so at once or after a confirmation
 * (AC33, AC34, AC35): the rule is `closingEligibility`'s. */
export function closingEligibilityOf(
  kind: MonthKind,
  checklist: readonly ChecklistItemView[],
): ClosingEligibility {
  // The rule reads only `complete`; the cast is for the shared type, which does not know the
  // pending-holds and manual-stale keys yet (see `MonthChecklistItemKey`).
  return closingEligibility({
    kind,
    items: checklist.map(({ key, complete }) => ({ key: key as ChecklistItemKey, complete })),
  });
}

/** What the confirmation lists: the checklist items that are not ticked. */
export function missingItems(checklist: readonly ChecklistItemView[]): MissingItem[] {
  return checklist
    .filter((item) => !item.complete)
    .map(({ key, title, note }) => ({ key, title, note }));
}
