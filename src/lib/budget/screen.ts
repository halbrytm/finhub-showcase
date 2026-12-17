import { isMonthKey, monthLabel, shiftMonth, shortDateLabel } from "@shared/calendar.ts";
import { type LineView, type OneOffView, type OutsidePlanReason } from "@shared/budget/month.ts";
import type { MonthItemView } from "@shared/budget/items.ts";
import type { ItemRefund } from "@shared/budget/types.ts";
import { exactSum } from "@shared/budget/pieces.ts";
import { refundFallsIn, refundYear } from "@shared/budget/refund-year.ts";
import { inMonth } from "@shared/month/labels.ts";
import { signedAmount } from "@shared/month/net.ts";
import { MINUS_SIGN, formatMagnitude, formatNet } from "@shared/money.ts";
import { polishPlural, transactionCount } from "@shared/plural.ts";
import { compareNames } from "@shared/text/names.ts";
import { NO_FILTERS } from "@shared/transactions/filter.ts";
import { toColorGroup, type ColorGroup } from "@/components/category-drawer/colours";
import { MONTH_PARAM } from "@/lib/selected-month";
import { serialiseListQuery } from "@/lib/transakcje/query";
import { BASE_CURRENCY, CASH_NAME } from "@/lib/transakcje/view";
import type { BudgetMonthData } from "./assemble";
import { BUDGET_PATH } from "./entry";

// The step from what `loadBudgetMonth` returns to what the budget month screen draws (spec §4.8,
// task E1, frames B1 `pxP5T`, B1b `jdgvW`, B1c `F0ZlHh`, B1e `cxsew`, B2 `pbuSC`). Every figure is
// `budgetMonthView`'s or `monthItems`' as given; this module only orders, labels and formats them,
// with the app's money helpers. The budget screens draw whole złoty (/pm-cpo 2026-10-27: the
// frames round): `formatMagnitude`/`formatNet`'s `wholeUnits` option, applied to each figure's own
// exact grosze value after any sum has been taken in grosze, never to a sum of rounded figures.
//
// Signs (§4.8 last bullet): the view's figures are in each side's own orientation (positive = money
// out on *Wydatki*, money in on *Przychody*); expenses are drawn with a minus, inflows and refunds
// with a plus. „Zostało” / „Brakuje” is planned − actual, unsigned when not below zero; below zero
// the header says „przekroczono o X zł” (Wydatki, red) / „ponad plan +X zł” (Przychody, in the
// inflow colour) and the line column „−X” / „+X”.

/** One row of `budget_plans`, as the month sheet and the arrows read them. */
export interface PlanSummary {
  year: number;
  status: "draft" | "approved";
}

export type Tone = "approved" | "draft";

export interface SheetYear {
  year: number;
  /** „plan zatwierdzony” / „plan wersja robocza”; `null` for the current year without a plan. */
  chip: { text: string; tone: Tone } | null;
}

export interface SummaryColumn {
  actual: string;
  plan: string;
  /** 0–1: how much of the plan the actual has reached. */
  fill: number;
  remaining: string;
  /** Spent beyond the plan (*Wydatki* only): drawn red. */
  over: boolean;
  /** Received beyond the plan (*Przychody* only): drawn in the inflow colour. */
  above: boolean;
  /** `null` unless the plan is approved (AC54). */
  baseline: string | null;
}

export interface LineRow {
  key: string;
  name: string;
  group: ColorGroup;
  /** Under the name: „refundowana · plan netto”, „wycofana · do końca roku”, „jeszcze nie wpłynęło”. */
  meta: string | null;
  plan: string;
  actual: string;
  remaining: string;
  /** Spent beyond the line's plan (*Wydatki*): the remaining is „−X”, drawn red. */
  over: boolean;
  /** Received beyond the line's plan (*Przychody*): the remaining is „+X”, in the inflow colour. */
  above: boolean;
  /** Transakcje for the category and the month; `null` for Drobne, which expands. */
  href: string | null;
  /** Drobne's members (AC53), every one, by actual; `null` for a category line. */
  members: { key: string; name: string; actual: string; href: string }[] | null;
  /** The „jednorazowe” rows shown under this line (§4.6, AC40). */
  oneOffs: OneOffRow[];
}

export interface OneOffRow {
  key: string;
  /** „jednorazowe”, or „jednorazowe · {kategoria}” under Drobne. */
  label: string;
  meta: string;
  actual: string;
  /** The transaction's details when the row is one piece, else Transakcje for the category. */
  href: string;
}

export interface LineSection {
  shown: LineRow[];
  /** Lines planned 0 with no movement in the month, behind „+ n linii bez ruchu” (frame B1). */
  hidden: LineRow[];
  /** Every line in the section's order, for when the hidden ones are revealed: each takes its own
   * place, not a place after the shown ones (verifier R3, round 3). */
  all: LineRow[];
  hiddenLabel: string | null;
}

export interface ItemRow {
  key: string;
  name: string;
  kind: "wydatek" | "wplyw";
  chips: { text: string; tone: "planowana" | "w_trakcie" | "zrealizowana" | "zalegla" }[];
  /** 0–1, or `null` for no bar. */
  fill: number | null;
  fillTone: "done" | "progress";
  left: string;
  right: string;
}

export interface OutsideRow {
  key: string;
  title: string;
  meta: string;
  amount: string;
  /** A card hold that is still pending (R17): drawn by `RowAmount` with the hourglass. */
  pending: boolean;
  /** The piece is flagged a one-off (AC51b): drawn with the ⚡ icon at the start of the row. */
  oneOff: boolean;
  href: string;
}

export interface CreatePrompt {
  year: number;
  prefill: "from_plan" | "from_actuals";
}

export interface BudgetScreen {
  month: string;
  title: string;
  state: BudgetMonthData["state"];
  chip: { text: string; tone: Tone } | null;
  previous: string | null;
  next: string | null;
  sheet: SheetYear[];
  /** B1e: „Utwórz plan {Y+1}” on the current month from 1 November while Y+1 has no plan. */
  nextYearCard: CreatePrompt | null;
  /** B2: the month's year has no plan. */
  empty: (CreatePrompt & { canCreate: boolean; body: string }) | null;
  /** B1c: rows in another currency, no figures (§8). */
  mixed: boolean;
  summary: { expenses: SummaryColumn; inflows: SummaryColumn; explanation: string } | null;
  expenseLines: LineSection | null;
  inflowLines: LineSection | null;
  /** „POZYCJE W LISTOPADZIE”. */
  itemsTitle: string;
  items: ItemRow[];
  /** Only on the current month (§4.8). */
  overdue: ItemRow[];
  outside: { rows: OutsideRow[]; total: string } | null;
  uncategorised: { text: string; href: string } | null;
}

/** The years of the month sheet (frame B1b note: „Lata z planem i bieżący rok”), newest first. */
export function sheetYears(plans: readonly PlanSummary[], currentYear: number): SheetYear[] {
  const byYear = new Map(plans.map((plan) => [plan.year, plan]));
  const years = [...new Set([...byYear.keys(), currentYear])].sort((a, b) => b - a);
  return years.map((year) => {
    const plan = byYear.get(year);
    return {
      year,
      chip: plan === undefined ? null
        : plan.status === "approved"
          ? { text: "plan zatwierdzony", tone: "approved" }
          : { text: "plan wersja robocza", tone: "draft" },
    };
  });
}

/** The months the screen reaches: from January of the earliest sheet year to December of the latest
 * one or of next year, whichever is later (B1b: the arrows cross a year's end; a month without a
 * plan is B2). */
export function monthBounds(plans: readonly PlanSummary[], currentYear: number): { first: string; last: string } {
  const years = [...plans.map((plan) => plan.year), currentYear];
  return { first: `${Math.min(...years)}-01`, last: `${Math.max(...years, currentYear + 1)}-12` };
}

/** The month the address asks for, or the current month when it asks for none or one out of reach. */
export function resolveBudgetMonth(
  requested: string | null | undefined,
  currentMonth: string,
  bounds: { first: string; last: string },
): string {
  if (!isMonthKey(requested) || requested < bounds.first || requested > bounds.last) return currentMonth;
  return requested;
}

/** Display-only rounding to whole złoty, half up, of the figure's own exact grosze (money.ts). */
const WHOLE = { wholeUnits: true } as const;

/** `−1 235` / `+1 235` / `0`: a signed whole-złoty figure without the currency, as the frames'
 * columns. A figure that rounds to nothing carries no sign. */
function signed(minor: number): string {
  const magnitude = formatMagnitude(minor, WHOLE);
  if (magnitude === "0") return magnitude;
  return `${minor < 0 ? MINUS_SIGN : "+"}${magnitude}`;
}

/** The line column „Bilans” (package 6 AC4, once „Zostało”/„Brakuje”), planned − actual: X; below
 * zero „−X” on *Wydatki*, „+X” on *Przychody* (money in above plan is not a shortfall). */
function remainingOf(minor: number, expense: boolean): string {
  const magnitude = formatMagnitude(minor, WHOLE);
  if (minor >= 0 || magnitude === "0") return magnitude;
  return `${expense ? MINUS_SIGN : "+"}${magnitude}`;
}

/**
 * Whether B1e's „Utwórz plan {Y+1}” card shows (spec §4.10): on the current month, from 1 November
 * (Warsaw) of the year, while the next year has no plan. A pure function of `today` (`YYYY-MM-DD`,
 * Warsaw, the loader's), the month on screen and the plans: no clock inside.
 */
export function showsNextYearCard(today: string, month: string, plans: readonly PlanSummary[]): boolean {
  const year = Number(today.slice(0, 4));
  return month === today.slice(0, 7)
    && today >= `${year}-11-01`
    && !plans.some((plan) => plan.year === year + 1);
}

function fillOf(actualMinor: number, plannedMinor: number): number {
  if (plannedMinor <= 0) return actualMinor > 0 ? 1 : 0;
  return Math.min(1, Math.max(0, actualMinor / plannedMinor));
}

function transakcjeHref(month: string, categoryId: string | null): string {
  return `/transakcje?${serialiseListQuery({
    month,
    filters: categoryId === null
      ? { ...NO_FILTERS, uncategorised: true }
      : { ...NO_FILTERS, categories: [categoryId] },
    sort: "chronologicznie",
    oneMonth: true,
  }).toString()}`;
}

function detailsHref(transactionId: string, month: string): string {
  const here = `${BUDGET_PATH}?${MONTH_PARAM}=${month}`;
  return `/transakcje/${transactionId}?wroc=${encodeURIComponent(here)}`;
}

/** The title of a row, as Transakcje draws it (`lib/transakcje/view.ts`). */
function rowTitle(row: { merchantDisplay: string | null; descriptionRaw: string | null; accountId: string | null }): string {
  return row.merchantDisplay?.trim() || row.descriptionRaw?.trim() || (row.accountId === null ? CASH_NAME : "Bez opisu");
}

const OUTSIDE_REASON: Record<OutsidePlanReason, (input: { category: string; month: string }) => string> = {
  jednorazowy: ({ category }) => `jednorazowy · ${category}`,
  linia_bez_kwoty: ({ month }) => `linia bez planu ${inMonth(month)}`,
  kategoria_wycofana: () => "kategoria wycofana",
};

/** The status chips of an item, §4.5's status first, then *zwrot zaległy*. */
function chipsOf(view: MonthItemView): ItemRow["chips"] {
  const chips: ItemRow["chips"] = [];
  if (view.status === "zrealizowana") chips.push({ text: "zrealizowana", tone: "zrealizowana" });
  else if (view.status === "zalegla") chips.push({ text: "zaległa", tone: "zalegla" });
  else if (view.status === "w_trakcie") chips.push({ text: "w trakcie", tone: "w_trakcie" });
  else if (view.status === "planowana") chips.push({ text: "planowana", tone: "planowana" });
  if (view.refundOverdue === true) chips.push({ text: "zwrot zaległy", tone: "zalegla" });
  return chips;
}

const MIXED_TEXT = "Suma niedostępna: transakcje w różnych walutach";

function monthOfKey(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, "0")}`;
}

/** Joins „we wrześniu”, „w październiku” as „we wrześniu i w październiku”. Takes month keys
 * (`YYYY-MM`), oldest first: a refund's month is in the year it falls in (`refund-year.ts`), which
 * is not always its item's plan year. */
function inMonths(keys: readonly string[]): string {
  const words = [...new Set(keys)].sort().map((key) => inMonth(key));
  return words.length <= 1 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} i ${words.at(-1)}`;
}

/** The refunds of `view`'s item falling in `month` of `year`, in the year each one counts in
 * (AC30a, D-2: `refund-year.ts`, never the month number alone), summed in grosze. */
function refundsInMonth(view: MonthItemView, year: number, month: number): number {
  return exactSum(view.item.refunds
    .filter((r) => refundFallsIn(view.planYear, r, year, month))
    .map((r) => r.amountMinor));
}

/** The item's payments in `month` of `year`: payments are in the item's own plan's year. */
function paymentsInMonth(view: MonthItemView, year: number, month: number): number {
  return view.planYear === year
    ? exactSum(view.item.payments.filter((p) => p.month === month).map((p) => p.amountMinor))
    : 0;
}

function itemRow(view: MonthItemView, input: { month: string; year: number; names: Record<string, string> }): ItemRow {
  const { item, planYear, progress } = view;
  const name = input.names[item.id] ?? "";
  const base = { key: item.id, name, kind: item.kind, chips: chipsOf(view) } as const;
  const m = Number(input.month.slice(5, 7));
  const expense = item.kind === "wydatek";
  // A *wydatek*'s money is drawn with a minus, a *wpływ*'s with a plus (§4.8).
  const show = (minor: number) => signed(expense ? -minor : minor);
  const pinnedInMonth = exactSum(view.pieces.filter((piece) => piece.row.resolvedDate.slice(0, 7) === input.month)
    .map((piece) => (expense ? 0 - signedAmount(piece.row) : signedAmount(piece.row))));

  if (progress.kind === "mixed-currencies") {
    return { ...base, fill: null, fillTone: "progress", left: MIXED_TEXT, right: "" };
  }
  const realised = progress.kind === "wydatek" ? progress.spentMinor : progress.receivedMinor;
  const fill = fillOf(realised, progress.plannedMinor);
  const fillTone = view.status === "zrealizowana" ? "done" : "progress";
  const left = view.pieces.length === 0
    ? "nic nie przypięto"
    : `${expense ? "wydano" : "wpłynęło"} ${show(realised)} z ${show(progress.plannedMinor)} zł`;

  if (view.plannedInMonth) {
    // Planned in this month: a payment (own year) or a refund falling in it, whichever plan's year
    // it is of (AC30a, §4.10).
    const payments = paymentsInMonth(view, input.year, m);
    const refunds = refundsInMonth(view, input.year, m);
    return { ...base, fill, fillTone, left, right: `${inMonth(input.month)} ${show(payments - refunds)}` };
  }
  if (planYear !== input.year) {
    // An item of another year's plan with a piece pinned in this month (AC55; frame B1 „Ferie 2027”).
    return {
      ...base, fill, fillTone,
      left: `plan ${planYear} · przypięto ${show(pinnedInMonth)} ${inMonth(input.month)}`,
      right: `z ${show(progress.plannedMinor)}`,
    };
  }
  return { ...base, fill, fillTone, left, right: `przypięto ${show(pinnedInMonth)}` };
}

/** The magnitude the item row's right column shows for the month, in grosze: its own-year payments
 * less refunds in m, else what is pinned in m — POZYCJE's order (/pm-cpo, 2026-10-28). */
function monthAmountOf(view: MonthItemView, month: string, year: number): number {
  const m = Number(month.slice(5, 7));
  if (view.plannedInMonth) {
    return Math.abs(paymentsInMonth(view, year, m) - refundsInMonth(view, year, m));
  }
  return Math.abs(exactSum(view.pieces.filter((piece) => piece.row.resolvedDate.slice(0, 7) === month)
    .map((piece) => signedAmount(piece.row))));
}

/** The oldest month (as `YYYY-MM`) of what an overdue item owes before the current month — ZALEGŁE's
 * order, oldest first (/pm-cpo, 2026-10-28). */
function oldestDueOf(view: MonthItemView, currentMonth: string): string {
  const { item, planYear } = view;
  const owed = view.status === "zalegla"
    ? item.payments.map((p) => monthOfKey(planYear, p.month))
    : item.refunds.map((r) => monthOfKey(refundYear(planYear, r), r.month));
  const keys = owed.filter((key) => key < currentMonth).sort();
  return keys[0] ?? currentMonth;
}

/** A *zaległa* item or one with *zwrot zaległy*, shown only on the current month (frame B1 „ZALEGŁE”). */
function overdueRow(view: MonthItemView, input: { month: string; names: Record<string, string> }): ItemRow {
  const { item, planYear, progress } = view;
  const base = { key: item.id, name: input.names[item.id] ?? "", kind: item.kind, chips: chipsOf(view) } as const;
  const current = Number(input.month.slice(5, 7));
  const currentYear = Number(input.month.slice(0, 4));
  const before = (month: number) => planYear < currentYear || month < current;
  // A refund is due when the month it falls in — in its own year (D-3) — is before this one.
  const refundDue = (r: ItemRefund) => monthOfKey(refundYear(planYear, r), r.month) < input.month;
  const expense = item.kind === "wydatek";
  if (progress.kind === "mixed-currencies") {
    return { ...base, fill: null, fillTone: "progress", left: MIXED_TEXT, right: "" };
  }
  if (view.status === "zalegla") {
    const due = item.payments.filter((p) => before(p.month));
    const dueMinor = exactSum(due.map((p) => p.amountMinor));
    const realised = progress.kind === "wydatek" ? progress.spentMinor : progress.receivedMinor;
    return {
      ...base,
      fill: fillOf(realised, progress.plannedMinor),
      fillTone: "progress",
      left: `plan ${inMonths(due.map((p) => monthOfKey(planYear, p.month)))}`,
      right: formatNet(expense ? -dueMinor : dueMinor, BASE_CURRENCY, WHOLE),
    };
  }
  const due = item.refunds.filter(refundDue);
  return {
    ...base,
    fill: null,
    fillTone: "progress",
    left: `zwrot planowany ${inMonths(due.map((r) => monthOfKey(refundYear(planYear, r), r.month)))}`,
    right: formatNet(exactSum(due.map((r) => r.amountMinor)), BASE_CURRENCY, WHOLE),
  };
}

const LINE_FORMS = { one: "linia", few: "linie", many: "linii" };

/** Builds what the budget month screen draws. No I/O, no clock: `today` and `currentMonth` are the
 * loader's, `plans` the page's own read of `budget_plans`. */
export function buildBudgetScreen(data: BudgetMonthData, plans: readonly PlanSummary[]): BudgetScreen {
  const { month, currentMonth, today } = data;
  const year = Number(month.slice(0, 4));
  const currentYear = Number(currentMonth.slice(0, 4));
  const bounds = monthBounds(plans, currentYear);
  const planYears = new Set(plans.map((plan) => plan.year));
  const categories = new Map(data.monthData.categories.map((category) => [category.id, category]));
  const nameOf = (id: string | null) => (id === null ? "Bez kategorii" : (categories.get(id)?.name ?? "Nieznana kategoria"));
  const groupOf = (id: string | null) => (id === null ? "nieskat" : toColorGroup(categories.get(id)?.colorGroup));
  const prompt = (y: number): CreatePrompt => ({ year: y, prefill: planYears.has(y - 1) ? "from_plan" : "from_actuals" });

  const nextYearCard = showsNextYearCard(today, month, plans) ? prompt(currentYear + 1) : null;
  const inMonthWords = inMonth(month);
  const itemsTitle = `POZYCJE ${inMonthWords.toUpperCase()}`;
  const names = data.itemNames;
  const byName = (a: MonthItemView, b: MonthItemView) => compareNames(names[a.item.id] ?? "", names[b.item.id] ?? "");
  // POZYCJE: the month's amount largest first, then name; ZALEGŁE: oldest due month first, then name
  // (/pm-cpo, 2026-10-28: the same data must come out in the same order every time).
  const items = data.items.filter((view) => view.plannedInMonth || view.pinnedInMonth)
    .sort((a, b) => monthAmountOf(b, month, year) - monthAmountOf(a, month, year) || byName(a, b))
    .map((view) => itemRow(view, { month, year, names }));
  const overdue = month === currentMonth
    ? data.items.filter((view) => !view.plannedInMonth && !view.pinnedInMonth)
      .sort((a, b) => oldestDueOf(a, currentMonth).localeCompare(oldestDueOf(b, currentMonth)) || byName(a, b))
      .map((view) => overdueRow(view, { month, names }))
    : [];

  const common = {
    month,
    title: monthLabel(month),
    state: data.state,
    previous: month > bounds.first ? shiftMonth(month, -1) : null,
    next: month < bounds.last ? shiftMonth(month, 1) : null,
    sheet: sheetYears(plans, currentYear),
    nextYearCard,
    itemsTitle,
    items,
    overdue,
  };

  const view = data.view;
  const uncategorisedCount = view?.uncategorisedCount ?? 0;
  const uncategorised = uncategorisedCount > 0
    ? {
      text: `${transactionCount(uncategorisedCount)} ${inMonthWords} bez kategorii — nie liczą się w budżecie`,
      href: transakcjeHref(month, null),
    }
    : null;

  if (data.state === "no-plan" || view === null) {
    const suggestions = planYears.has(year - 1) ? `, a pozycje z ${year - 1} trafią jako propozycje` : "";
    return {
      ...common,
      chip: null,
      empty: {
        ...prompt(year),
        canCreate: year === currentYear || year === currentYear + 1,
        body: `Plan wypełni się z ${year - 1}: średnia z każdej kategorii${suggestions}. Poprawisz go na ekranie planowania — najwygodniej na laptopie.`,
      },
      mixed: false, summary: null, expenseLines: null, inflowLines: null, outside: null, uncategorised: null,
    };
  }

  const chip = data.state === "approved"
    ? { text: `Plan ${year} · zatwierdzony`, tone: "approved" as const }
    : { text: `Plan ${year} · wersja robocza`, tone: "draft" as const };
  const figures = view.figures;
  if (figures.kind === "mixed-currencies") {
    return {
      ...common, chip, empty: null, mixed: true, summary: null, expenseLines: null, inflowLines: null,
      items: [], overdue: [], outside: null, uncategorised,
    };
  }

  const baseline = data.baseline;
  // Planned − actual, in grosze, before anything is rounded.
  const expensesLeftMinor = figures.plannedExpensesMinor - figures.actualExpensesMinor;
  const inflowsLeftMinor = figures.plannedInflowsMinor - figures.actualInflowsMinor;
  const summary = {
    expenses: {
      actual: formatNet(-figures.actualExpensesMinor, BASE_CURRENCY, WHOLE),
      plan: `z planu ${formatNet(-figures.plannedExpensesMinor, BASE_CURRENCY, WHOLE)}`,
      fill: fillOf(figures.actualExpensesMinor, figures.plannedExpensesMinor),
      remaining: expensesLeftMinor >= 0
        ? `zostało ${formatMagnitude(expensesLeftMinor, WHOLE)} zł`
        : `przekroczono o ${formatMagnitude(expensesLeftMinor, WHOLE)} zł`,
      over: expensesLeftMinor < 0,
      above: false,
      baseline: baseline === null ? null : `bazowy ${formatNet(-baseline.plannedExpensesMinor, BASE_CURRENCY, WHOLE)}`,
    },
    inflows: {
      actual: formatNet(figures.actualInflowsMinor, BASE_CURRENCY, WHOLE),
      plan: `z planu ${formatNet(figures.plannedInflowsMinor, BASE_CURRENCY, WHOLE)}`,
      fill: fillOf(figures.actualInflowsMinor, figures.plannedInflowsMinor),
      remaining: inflowsLeftMinor >= 0
        ? `brakuje ${formatMagnitude(inflowsLeftMinor, WHOLE)} zł`
        : `ponad plan +${formatMagnitude(inflowsLeftMinor, WHOLE)} zł`,
      over: false,
      above: inflowsLeftMinor < 0,
      baseline: baseline === null ? null : `bazowy ${formatNet(baseline.plannedInflowsMinor, BASE_CURRENCY, WHOLE)}`,
    },
    explanation: data.state === "approved"
      ? "Faktycznie = kategorie bez przypiętych i jednorazowych + przypięte do pozycji. Bazowy = plan z dnia zatwierdzenia."
      : "Faktycznie = kategorie bez przypiętych i jednorazowych + przypięte do pozycji.",
  };

  // „jednorazowe” rows, under the line they belong to (§4.6).
  const oneOffsByLine = new Map<string, OneOffView[]>();
  for (const oneOff of figures.oneOffs) {
    if (oneOff.lineKey === null) continue; // a category without a line: only „Nieplanowane”, below
    oneOffsByLine.set(oneOff.lineKey, [...(oneOffsByLine.get(oneOff.lineKey) ?? []), oneOff]);
  }
  const oneOffRow = (oneOff: OneOffView, underDrobne: boolean): OneOffRow => {
    const single = oneOff.pieces.length === 1 ? (oneOff.pieces[0] ?? null) : null;
    return {
      key: `${oneOff.categoryId}:jednorazowe`,
      label: underDrobne ? `jednorazowe · ${nameOf(oneOff.categoryId)}` : "jednorazowe",
      meta: oneOff.side === "wydatki" ? "poza linią · w „Nieplanowane”" : "poza linią",
      actual: signed(oneOff.side === "wydatki" ? -oneOff.netMinor : oneOff.netMinor),
      href: single !== null ? detailsHref(single.transactionId, month) : transakcjeHref(month, oneOff.categoryId),
    };
  };

  const lineRow = (line: LineView): LineRow => {
    const expense = line.side === "wydatki";
    const show = (minor: number) => signed(expense ? -minor : minor);
    const remainingMinor = line.plannedMinor - line.actualMinor;
    const drobne = line.kind === "drobne";
    const members = line.members === null ? null
      : [...line.members]
        .sort((a, b) => b.actualMinor - a.actualMinor || compareNames(nameOf(a.categoryId), nameOf(b.categoryId)))
        .map((member) => ({
          key: member.categoryId,
          name: nameOf(member.categoryId),
          actual: signed(-member.actualMinor),
          href: transakcjeHref(month, member.categoryId),
        }));
    let meta: string | null = null;
    if (drobne) meta = `${line.members?.length ?? 0} ${polishPlural(line.members?.length ?? 0, { one: "kategoria", few: "kategorie", many: "kategorii" })}`;
    else if (line.retired) meta = "wycofana · do końca roku";
    else if (line.refundMinor !== 0) meta = "refundowana · plan netto";
    else if (!expense && line.plannedMinor > 0 && line.actualMinor === 0) meta = "jeszcze nie wpłynęło";
    return {
      key: line.key,
      name: drobne ? "Drobne wydatki" : nameOf(line.categoryId),
      group: drobne ? "neutral" : groupOf(line.categoryId),
      meta,
      plan: show(line.plannedMinor),
      actual: show(line.actualMinor),
      remaining: remainingOf(remainingMinor, expense),
      over: expense && remainingMinor < 0,
      above: !expense && remainingMinor < 0,
      href: drobne ? null : transakcjeHref(month, line.categoryId),
      members,
      oneOffs: (oneOffsByLine.get(line.key) ?? []).map((oneOff) => oneOffRow(oneOff, drobne)),
    };
  };

  const section = (lines: readonly LineView[]): LineSection => {
    // The phone's own order (package 6 AC3; the grid keeps the year-total order, decision 12): by
    // the month's actual, largest first, ties by the month's plan, largest first, then by name;
    // Drobne as any line, the lines without movement too. „Largest” is in the side's own
    // orientation, the sign the screen shows: most money out on *Wydatki* (drawn „−X”), most money
    // in on *Przychody* („+X”). A line whose figure runs the other way — a net refund on *Wydatki*
    // („+X”), money returned on *Przychody* („−X”) — is below a line at 0, the largest such last.
    const nameOfLine = (line: LineView) => (line.kind === "drobne" ? "Drobne wydatki" : nameOf(line.categoryId));
    const ordered = [...lines].sort((a, b) =>
      b.actualMinor - a.actualMinor || b.plannedMinor - a.plannedMinor
        || compareNames(nameOfLine(a), nameOfLine(b)));
    const still = (line: LineView) => line.plannedMinor === 0 && line.actualMinor === 0
      && !oneOffsByLine.has(line.key) && (line.members ?? []).every((member) => member.actualMinor === 0);
    const rows = ordered.map((line) => ({ row: lineRow(line), still: still(line) }));
    const shown = rows.filter((entry) => !entry.still).map((entry) => entry.row);
    const hidden = rows.filter((entry) => entry.still).map((entry) => entry.row);
    return {
      shown,
      hidden,
      all: rows.map((entry) => entry.row),
      hiddenLabel: hidden.length === 0 ? null
        : `+ ${hidden.length} ${polishPlural(hidden.length, LINE_FORMS)} bez ruchu w tym miesiącu`,
    };
  };

  // Every piece of „Nieplanowane”, plus any flagged piece of a category with no line (`lineKey: null`:
  // it has no line to hang a „jednorazowe” row under, a *Przychody* one included): listed like any
  // retired-category piece, „kategoria wycofana”, once.
  const outsideEntries = [...figures.outsidePlan];
  const listed = new Set(outsideEntries.map((entry) => entry.piece.key));
  for (const oneOff of figures.oneOffs) {
    if (oneOff.lineKey !== null) continue;
    for (const piece of oneOff.pieces) {
      if (listed.has(piece.key)) continue;
      listed.add(piece.key);
      outsideEntries.push({ piece, reason: "kategoria_wycofana" });
    }
  }
  // NIEPLANOWANE: newest date first, then the amount largest first, then the title (/pm-cpo, 2026-10-28).
  outsideEntries.sort((a, b) => b.piece.row.resolvedDate.localeCompare(a.piece.row.resolvedDate)
    || Math.abs(signedAmount(b.piece.row)) - Math.abs(signedAmount(a.piece.row))
    || compareNames(rowTitle(a.piece.row), rowTitle(b.piece.row)));
  const pendingIds = new Set(data.monthData.pendingIds);
  const outsideRows = outsideEntries.map(({ piece, reason }): OutsideRow => ({
    key: piece.key,
    title: rowTitle(piece.row),
    meta: `${OUTSIDE_REASON[reason]({ category: nameOf(piece.row.categoryId), month })} · ${shortDateLabel(piece.row.resolvedDate)}`,
    amount: formatNet(signedAmount(piece.row), piece.row.currency, WHOLE),
    pending: pendingIds.has(piece.transactionId),
    oneOff: piece.flagged,
    href: detailsHref(piece.transactionId, month),
  }));

  return {
    ...common,
    chip,
    empty: null,
    mixed: false,
    summary,
    expenseLines: section(figures.expenseLines),
    inflowLines: section(figures.inflowLines),
    outside: outsideRows.length === 0 ? null : {
      rows: outsideRows,
      total: formatNet(exactSum(outsideEntries.map((entry) => signedAmount(entry.piece.row))), BASE_CURRENCY, WHOLE),
    },
    uncategorised,
  };
}

