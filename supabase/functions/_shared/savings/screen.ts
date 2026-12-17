/**
 * The savings screens' words, figures and chart geometry (.ai/specs/2026-10-24-savings-detail.md §4.2,
 * §4.3; AC9–AC14, AC16–AC19; task S2, #153), over S1's `SavingsView` (`series.ts`). Nothing here
 * computes a balance or a change: every figure is S1's, and this module only chooses which one a
 * screen shows for a mode and a month, and how it reads. The look is frames O2–O3d
 * (`.ai/design/savings/frames.html`).
 *
 * Dependency-free with no I/O and no clock (AGENTS.md, "Domain logic goes in supabase/functions/_shared/").
 * It runs on the server and in the browser alike: the screens rebuild their view on every tap
 * without asking the server.
 *
 * AMOUNTS. A balance reads in full, `68 000,00 zł`, as on Home. A change, a part, interest and the
 * scale read in whole złoty, `+2 150 zł`, as the frames draw them: the grosze are rounded half away
 * from zero by integer arithmetic (`roundDiv`), never through a float.
 *
 * NO LINE BREAK INSIDE A VALUE. An amount never breaks between its digit groups or from its „zł”
 * (or „tys.”), and a date never breaks from the word before it („do wyciągu z 3.10”, „stan na 3.10”):
 * every such join goes through `together`, which puts U+00A0 NO-BREAK SPACE there — the character
 * `money.ts` already puts between digit groups (`THOUSANDS_SEPARATOR`). `money.ts`'s own
 * `CURRENCY_SEPARATOR` is an ordinary space, so these screens do not use it.
 *
 * THE SHOWN MONTH. With no month selected the screens show the current month („dziś”); a selected
 * month is one of the view's months. In the current month „month end” is today (§4.1).
 *
 * THE WINDOW (task S4, #163; §4.2 „More history”). The view's months are the whole history (at least
 * 12, `window.ts`); a chart draws the 12 of its window, which ends at the current month unless panned.
 * Panning moves the chart only: the header, the list, the interest and the line of numbers depend on
 * the mode and the shown month, never on the window, so a function here takes a window only when it
 * draws the chart (its bars, its scale, AC12c; its title, AC12b; the archive lines under its bars).
 */

import { MINUS_SIGN, THOUSANDS_SEPARATOR, formatMagnitude } from "../money.ts";
import { inMonth, monthGenitive, monthNominative } from "../month/labels.ts";
import type { ChangeParts, PositionMonth, PositionSeries, SavingsMonthTotal, SavingsView } from "./series.ts";
import { SAVINGS_MONTH_COUNT } from "./series.ts";
import { currentMonthOf, isCurrentWindow, windowEnds, windowMonths } from "./window.ts";

// ---------------------------------------------------------------------------
// The address: mode and selected month (AC16, AC17)
// ---------------------------------------------------------------------------

export type SavingsMode = "stan" | "zmiana";

/** `?tryb=zmiana`; Stan, the default on entry (AC9), is the address without it. */
export const MODE_PARAM = "tryb";
/**
 * `?wybrany=2026-07`: the tapped month. Deliberately not `miesiac`: the tab bar hands the address's
 * `miesiac` on to Transakcje and Miesiąc (`src/components/tab-bar.tsx`), and a month tapped to look at
 * savings must not move those screens.
 */
export const SELECTED_PARAM = "wybrany";

export function parseMode(value: string | null | undefined): SavingsMode {
  return value === "zmiana" ? "zmiana" : "stan";
}

/** The selected month, only when it is one of the chart's months; anything else selects nothing. */
export function parseSelected(value: string | null | undefined, months: readonly string[]): string | null {
  return typeof value === "string" && months.includes(value) ? value : null;
}

/**
 * `?okno=2026-04`: the month a panned window ends at (AC17: Back from a detail keeps the window). The
 * default window, ending at the current month, is the address without it.
 */
export const WINDOW_PARAM = "okno";

/**
 * A panned window's end month, only when a window can end there and it is not the current month (the
 * default); anything else — a month too far back, one that leaves fewer than 12 months, a stray value —
 * is the default window, `null`.
 */
export function parseWindowEnd(value: string | null | undefined, months: readonly string[]): string | null {
  if (typeof value !== "string" || !windowEnds(months).includes(value)) return null;
  return value === currentMonthOf(months) ? null : value;
}

/** `?tryb=zmiana&wybrany=2026-04&okno=2026-06`, or `""` for Stan with nothing selected and the default
 * window. */
export function savingsQuery(mode: SavingsMode, selected: string | null, windowEnd: string | null = null): string {
  const params: string[] = [];
  if (mode === "zmiana") params.push(`${MODE_PARAM}=zmiana`);
  if (selected !== null) params.push(`${SELECTED_PARAM}=${selected}`);
  if (windowEnd !== null) params.push(`${WINDOW_PARAM}=${windowEnd}`);
  return params.length === 0 ? "" : `?${params.join("&")}`;
}

// ---------------------------------------------------------------------------
// Words
// ---------------------------------------------------------------------------

/** U+00A0 NO-BREAK SPACE, as `money.ts`'s `THOUSANDS_SEPARATOR`. */
const NO_BREAK_SPACE = "\u00A0";

/**
 * `left` and `right` joined so that a line never breaks between them: an amount and „zł”
 * (`2 150 zł`), a level and „tys.”, a date and the word before it (`do wyciągu z 3.10`). The one
 * place these screens glue a value together (frame review of #153, 2026-10-25).
 */
function together(left: string, right: string): string {
  return `${left}${NO_BREAK_SPACE}${right}`;
}

/**
 * A second line of parts („plik XML · wypłaty −11 000 · inne +3 870 · do wyciągu z 30.09”): no part ever breaks
 * inside, and a line may break only after a „ · ” separator — the space before the dot is a no-break space, the one
 * after it the only breakable one (#161, /pm-cpo 2026-10-25).
 */
function metaLine(parts: readonly string[]): string {
  return parts.map((part) => part.replace(/ /g, NO_BREAK_SPACE)).join(`${NO_BREAK_SPACE}· `);
}

const INSTRUMENTAL = [
  "styczniem",
  "lutym",
  "marcem",
  "kwietniem",
  "majem",
  "czerwcem",
  "lipcem",
  "sierpniem",
  "wrześniem",
  "październikiem",
  "listopadem",
  "grudniem",
] as const;

const ABBREVIATIONS = ["sty", "lut", "mar", "kwi", "maj", "cze", "lip", "sie", "wrz", "paź", "lis", "gru"] as const;

function monthIndex(month: string): number {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error(`savings: not a month key: ${month}`);
  return Number(month.slice(5, 7)) - 1;
}

function capitalise(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** `paź`: a bar's label (frames O2–O3d). */
export function monthAbbreviation(month: string): string {
  return ABBREVIATIONS[monthIndex(month)] as string;
}

/** `przed lipcem`. */
function beforeMonth(month: string): string {
  return `przed ${INSTRUMENTAL[monthIndex(month)] as string}`;
}

/** `15.10`: the day without a leading zero, the month with one, as Home's `manualDayLabel`. */
export function dayMonth(day: string): string {
  return `${Number(day.slice(8, 10))}.${day.slice(5, 7)}`;
}

/**
 * ` 2025` for a month outside the current year, `""` inside it: months outside the current year carry
 * their year in the header, the list title and the line of numbers (§4.2, /pm-cpo 2026-10-25, c2e2d45:
 * „na koniec października 2025”, „W październiku 2025”); months of the current year read as before.
 */
export function yearSuffix(month: string, current: string): string {
  return month.slice(0, 4) === current.slice(0, 4) ? "" : ` ${month.slice(0, 4)}`;
}

/** `sty 2026`: the app's short month form with its year (the line of numbers' „od sty 2026”). */
export function shortMonthWithYear(month: string): string {
  return `${monthAbbreviation(month)} ${month.slice(0, 4)}`;
}

/** `kwiecień 2026`: a bar's accessible name. */
export function monthWithYear(month: string): string {
  return `${monthNominative(month)} ${month.slice(0, 4)}`;
}

/** The chart's section title with the default window (frames O2–O3d, „Tytul”). */
export const CHART_TITLE = "OSTATNIE 12 MIESIĘCY";

/** `MAJ 2025 – KWI 2026`: a window's range, its first and last month (frame O2e, „Tytul”). */
export function windowRange(window: readonly string[]): string {
  const first = window[0];
  const last = window[window.length - 1];
  if (first === undefined || last === undefined) throw new Error("savings: an empty window has no range");
  const named = (month: string) => `${monthAbbreviation(month).toUpperCase()} ${month.slice(0, 4)}`;
  return `${named(first)} – ${named(last)}`;
}

/**
 * AC12b: the chart's section title — „OSTATNIE 12 MIESIĘCY” for the window ending at the current month,
 * the window's range (`MAJ 2025 – KWI 2026`) while it is panned.
 */
export function chartTitle(months: readonly string[], windowEnd: string | null): string {
  return isCurrentWindow(months, windowEnd) ? CHART_TITLE : windowRange(windowMonths(months, windowEnd));
}

/** The chart's section action: „dotknij miesiąc”, „dziś ›” or „pokaż dziś ×”. */
export type ChartAction = { kind: "hint"; text: string } | { kind: "today"; text: string } | { kind: "clear"; text: string };

/**
 * The action beside the chart's title (§4.2, AC12b, AC13; frames O2, O2b, O2e). A selected month shows
 * „pokaż dziś ×”, which clears it and returns the window to the current month; with nothing selected, a
 * panned window shows „dziś ›” (in place of „dotknij miesiąc”, §4.2), which returns the window; else the
 * hint „dotknij miesiąc”. While a month is selected in a panned window „pokaż dziś ×” stays: it is the
 * one way to clear a selection, and it pans back too (§4.2: „„pokaż dziś ×” also pans back”).
 */
export function chartAction(months: readonly string[], windowEnd: string | null, selected: string | null): ChartAction {
  if (selected !== null) return { kind: "clear", text: "pokaż dziś ×" };
  if (!isCurrentWindow(months, windowEnd)) return { kind: "today", text: "dziś ›" };
  return { kind: "hint", text: "dotknij miesiąc" };
}

// ---------------------------------------------------------------------------
// Amounts
// ---------------------------------------------------------------------------

/** `a / b` rounded half away from zero, `b` > 0, by integer arithmetic only. */
export function roundDiv(a: number, b: number): number {
  if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || b <= 0) {
    throw new Error(`savings: roundDiv takes safe integers and a positive divisor, got ${a} / ${b}`);
  }
  const remainder = a % b;
  const quotient = (a - remainder) / b;
  if (2 * Math.abs(remainder) >= b) return quotient + (a < 0 ? -1 : 1);
  return quotient;
}

function grouped(whole: number): string {
  return String(Math.abs(whole)).replace(/\B(?=(\d{3})+(?!\d))/g, THOUSANDS_SEPARATOR);
}

/** `68 000,00 zł`, `−12,00 zł`: a balance in full, signed only when negative (Home's `formatBalance`). */
export function formatBalance(minor: number): string {
  return together(`${minor < 0 ? MINUS_SIGN : ""}${formatMagnitude(minor)}`, "zł");
}

/** `+2 150`, `−1 000`, `0`: whole złoty, signed by the rounded value. `plusZero` writes `+0`. */
export function signedWhole(minor: number, plusZero = false): string {
  const whole = roundDiv(minor, 100);
  const sign = whole > 0 || (whole === 0 && plusZero) ? "+" : whole < 0 ? MINUS_SIGN : "";
  return `${sign}${grouped(whole)}`;
}

/** `+2 150 zł`, `−1 000 zł`, `0 zł` (`+0 zł` with `plusZero`, as the interest section, AC15). */
export function formatChange(minor: number, plusZero = false): string {
  return together(signedWhole(minor, plusZero), "zł");
}

/** What colours a signed figure: a gain, a loss, or neither (zero, or no figure). */
export type Tone = "gain" | "loss" | "none";

export function toneOf(minor: number | null): Tone {
  if (minor === null) return "none";
  const whole = roundDiv(minor, 100);
  return whole > 0 ? "gain" : whole < 0 ? "loss" : "none";
}

/** No figure: a change with no month before it, a total with no position. */
export const NO_FIGURE = "—";
/** §4.2, AC7: a position with no data in the shown month. */
export const NO_DATA = "brak danych";
/** The app's wording for a sum it cannot give (`src/app/(app)/miesiac/page.tsx`); the brief's copy for
 * a position in S1's `mixed` state. */
export const MIXED_LINE = "Suma niedostępna: transakcja w innej walucie";
/** The brief's copy under a header total flagged `incomplete`. */
export const INCOMPLETE_LINE = "bez pozycji w innej walucie";

// ---------------------------------------------------------------------------
// The chart's scale (AC11)
// ---------------------------------------------------------------------------

/** The digits of a round level, ×10: 1, 1,5, 2, 2,5, 3, 3,5, 4, 5, 6, 7, 7,5, 8 times a power of ten. */
const ROUND_DIGITS = [10, 15, 20, 25, 30, 35, 40, 50, 60, 70, 75, 80] as const;

/** Every round level in whole złoty, as grosze, ascending: 1 zł up to 8·10¹² zł. */
const ROUND_LEVELS: readonly number[] = (() => {
  const levels: number[] = [];
  for (let power = 1; power <= 1e12; power *= 10) {
    for (const digits of ROUND_DIGITS) {
      const tenths = digits * power;
      if (tenths % 10 === 0) levels.push((tenths / 10) * 100);
    }
  }
  return levels;
})();

/** The largest round level ≤ `minor`, or `null` when `minor` is below 1 zł. */
function roundAtMost(minor: number): number | null {
  let found: number | null = null;
  for (const level of ROUND_LEVELS) {
    if (level > minor) break;
    found = level;
  }
  return found;
}

/** The smallest round level ≥ `minor`. */
function roundAtLeast(minor: number): number {
  for (const level of ROUND_LEVELS) if (level >= minor) return level;
  return ROUND_LEVELS[ROUND_LEVELS.length - 1] as number;
}

export interface ScaleLevel {
  /** Grosze. */
  value: number;
  /** `140 tys.`, `+2,5 tys.`, `−1 tys.`, `700`, `0`. */
  label: string;
}

export interface ChartScale {
  /** The value at the top of the plot (grosze, ≥ 0). */
  top: number;
  /** The value at the bottom of the plot (grosze, ≤ 0). */
  bottom: number;
  /** Top to bottom; always holds 0. */
  levels: ScaleLevel[];
}

/** `140 tys.`, `2,5 tys.` from 1 000 zł, `700` below it; `signed` writes `+` before a gain (Zmiana). */
export function scaleLabel(minor: number, signed: boolean): string {
  const zl = roundDiv(minor, 100);
  if (zl === 0) return "0";
  const sign = zl < 0 ? MINUS_SIGN : signed ? "+" : "";
  const magnitude = Math.abs(zl);
  if (magnitude < 1000) return `${sign}${grouped(magnitude)}`;
  const thousands = Math.trunc(magnitude / 1000);
  const hundreds = Math.trunc((magnitude % 1000) / 100);
  return together(`${sign}${grouped(thousands)}${hundreds === 0 ? "" : `,${hundreds}`}`, "tys.");
}

/** The fewest pixels between two levels' lines, so that their labels (9 px type) never touch. */
const LEVEL_GAP_PX = 12;

/**
 * A flat chart (every bar at 0: a manual item not updated all year, frame O2c's WrzosBank „bez zmiany”)
 * has nothing to measure, yet every chart shows 2–3 levels (AC11). It is drawn as if its tallest bar
 * were 2 000 zł: levels 1 tys. and 2 tys. above 0. 1 000 zł is where the labels switch to „tys.” and the
 * order of a month's saving in the frames (+750 zł in O3c, +1,5 tys. … +5 tys. in O2c/O3d), so the empty
 * plot reads as „no change at the scale this screen usually shows”, not as a scale of a few złoty.
 */
const FLAT_LEVEL = 100_000;

/** The level h of a side whose bars reach `extent`: the largest round level with 2h ≤ `extent` (so both
 * h and 2h cross the bars); below 2 zł, where none fits, the smallest round level at or above half of it. */
function halfLevel(extent: number): number {
  return roundAtMost(Math.floor(extent / 2)) ?? roundAtLeast(Math.ceil(extent / 2));
}

interface ScaleShape {
  top: number;
  bottom: number;
  /** Every level, 0 included. */
  values: number[];
}

/** No two lines closer than a label's height, on a plot from `top` to `bottom`. */
function readable({ top, bottom, values }: ScaleShape, plotHeight: number): boolean {
  const range = top - bottom;
  if (range <= 0) return false;
  const sorted = [...values].sort((a, b) => b - a);
  for (let i = 1; i < sorted.length; i += 1) {
    const gap = (plotHeight * ((sorted[i - 1] as number) - (sorted[i] as number))) / range;
    if (gap < LEVEL_GAP_PX) return false;
  }
  return true;
}

/**
 * Gains and losses on one even step chosen from the whole range: the smallest round step s for which
 * the bars fit within at most three of its multiples (at least one on each side), the plot reaching out
 * to them. Each step then takes a third of the plot or more, so the labels stay readable however
 * lopsided the bars are — +1 000 zł months beside one −20 000 zł month give +10 tys. | 0 | −10 tys. |
 * −20 tys. Every multiple is round: at most 2s is ever used, and twice a round level has at most two
 * significant digits.
 */
function evenScale(high: number, depth: number): ScaleShape {
  for (const step of ROUND_LEVELS) {
    const above = Math.ceil(high / step);
    const below = Math.ceil(depth / step);
    if (above + below > 3) continue;
    const values = [0];
    for (let k = 1; k <= above; k += 1) values.push(k * step);
    for (let k = 1; k <= below; k += 1) values.push(0 - k * step);
    return { top: above * step, bottom: 0 - below * step, values };
  }
  // Beyond 8·10¹² zł: unreachable for a household, kept total so the function always answers.
  const last = ROUND_LEVELS[ROUND_LEVELS.length - 1] as number;
  return { top: Math.max(high, last), bottom: Math.min(0 - depth, 0 - last), values: [last, 0, 0 - last] };
}

/**
 * AC11 and the rule beside the frames: 2–3 round levels with lines behind the bars, „tys.” from
 * 1 000 zł; Zmiana always has 0, and a negative level when any bar is below zero — and a positive one
 * when any bar is above zero, however small beside a loss.
 *
 * The bars fill the plot: its top is the tallest stack, its bottom the deepest loss (or 0).
 * - One side only: the levels are h and 2h, h the largest round level with 2h at or below the extreme
 *   (so both lines cross the bars, as frames O2 and O3 draw 70/140 tys. and 30/60 tys.).
 * - Both sides: first the frames' shape (frame O2c draws +2,5/+5 tys. and −1 tys.) — h and 2h above zero and
 *   one level below, the largest round level within the deepest loss, moved down to the first round
 *   level a label's height below 0 when the loss is too shallow to be told from 0. When any two of those
 *   lines would touch (a loss many times the largest gain, which squeezes h and 2h against 0), the
 *   levels are instead one even step chosen from the whole range (`evenScale`).
 * - Flat (every bar 0): `FLAT_LEVEL`.
 * No level is ever dropped: each shape above keeps its lines apart by construction or by the check.
 */
export function chartScale(
  maxPositive: number,
  minNegative: number,
  mode: SavingsMode,
  plotHeight: number,
): ChartScale {
  const signed = mode === "zmiana";
  const high = Math.max(0, maxPositive);
  const depth = 0 - Math.min(0, minNegative);
  let shape: ScaleShape;

  if (high === 0 && depth === 0) {
    shape = { top: 2 * FLAT_LEVEL, bottom: 0, values: [2 * FLAT_LEVEL, FLAT_LEVEL, 0] };
  } else if (depth === 0) {
    const half = halfLevel(high);
    shape = { top: Math.max(high, 2 * half), bottom: 0, values: [2 * half, half, 0] };
  } else if (high === 0) {
    // Nothing above zero: the losses take the plot, with two levels as the gains would.
    const half = halfLevel(depth);
    shape = { top: 0, bottom: Math.min(0 - depth, 0 - 2 * half), values: [0, 0 - half, 0 - 2 * half] };
  } else {
    const half = halfLevel(high);
    const top = Math.max(high, 2 * half);
    let level = roundAtMost(depth) ?? roundAtLeast(depth);
    const pixelsBelowZero = (value: number) => (plotHeight * value) / (top + Math.max(depth, value));
    while (pixelsBelowZero(level) < LEVEL_GAP_PX && level < (ROUND_LEVELS[ROUND_LEVELS.length - 1] as number)) {
      level = roundAtLeast(level + 1);
    }
    const framed: ScaleShape = {
      top,
      bottom: Math.min(0 - depth, 0 - level),
      values: [2 * half, half, 0, 0 - level],
    };
    shape = readable(framed, plotHeight) ? framed : evenScale(high, depth);
  }

  // Stan draws no 0 line of its own (the bars stand on the plot's floor), but labels it.
  const levels = [...shape.values].sort((a, b) => b - a).map((value) => ({ value, label: scaleLabel(value, signed) }));
  return { top: shape.top, bottom: shape.bottom, levels };
}

// ---------------------------------------------------------------------------
// Bars (AC9, AC10)
// ---------------------------------------------------------------------------

export interface BarSegment {
  /** `month:positionKey`: one segment per position and month in both modes, so a mode switch moves
   * each from its old place to its new one (AC22b). */
  id: string;
  colour: string;
  /** Grosze; `from` ≤ `to`. Both 0 for a position with nothing in that bar. */
  from: number;
  to: number;
}

export interface ChartBar {
  month: string;
  segments: BarSegment[];
  /** The top of the gains (≥ 0) and the bottom of the losses (≤ 0). */
  high: number;
  low: number;
  /** Zmiana: the bar has no change to show („—”, the first bar without the 13th month back). */
  dash: boolean;
  /** The bar's accessible name: the month and its total. */
  label: string;
}

export interface ChartSeries {
  /** One per month of the window, oldest left (AC12a: always 12 bars). */
  bars: ChartBar[];
  /** AC12c: computed from these bars only. */
  scale: ChartScale;
}

/**
 * The bars of every month of the history, for the swipe: a panned chart moves them all with one
 * transform, so the months beside the window slide in under the finger (§4.4). Drawn on the window's
 * scale (`ChartSeries.scale`); the window's own bars are `bars.slice(first, first + 12)`, the same as
 * `ChartSeries.bars`.
 */
export interface ChartStrip {
  /** One per month of the view, oldest first. */
  bars: ChartBar[];
  /** The index of the window's first month in `bars`. */
  first: number;
}

/** One position's value in a bar: its balance (Stan) or its change (Zmiana); `null` for none. */
function cellValue(cell: PositionMonth, mode: SavingsMode): number | null {
  if (mode === "zmiana") return cell.changeMinor;
  return cell.balance?.state === "value" ? cell.balance.balanceMinor : null;
}

/** Stacks values into segments: gains up from 0, losses down from 0, each in the given order (the
 * first nearest the zero line), as frames O2 and O2c stack them. */
function stack(
  month: string,
  values: readonly { key: string; colour: string; value: number | null }[],
): { segments: BarSegment[]; high: number; low: number } {
  let high = 0;
  let low = 0;
  const segments = values.map(({ key, colour, value }): BarSegment => {
    const id = `${month}:${key}`;
    if (value === null || value === 0) {
      return { id, colour, from: 0, to: 0 };
    }
    if (value > 0) {
      const segment = { id, colour, from: high, to: high + value };
      high += value;
      return segment;
    }
    const segment = { id, colour, from: low + value, to: low };
    low += value;
    return segment;
  });
  return { segments, high, low };
}

function totalAt(view: SavingsView, month: string): SavingsMonthTotal {
  const total = view.totals.find((entry) => entry.month === month);
  if (total === undefined) throw new Error(`savings: ${month} is not one of the view's months`);
  return total;
}

function monthAt(series: PositionSeries, month: string): PositionMonth {
  const cell = series.months.find((entry) => entry.month === month);
  if (cell === undefined) throw new Error(`savings: ${month} is not one of the position's months`);
  return cell;
}

/** The savings screen's bars for `months` (§4.2): every position stacked, one colour each. */
function savingsBars(view: SavingsView, mode: SavingsMode, months: readonly string[]): ChartBar[] {
  // §4.2 (f1e0593): every bar stacks in today's list order — largest month-end balance today at the bottom, a
  // position with no balance today on top, ties by colour order — the same order in every bar (`listOrder`),
  // whatever the window: „today” is the current month, never the window's last.
  const today = listOrder(view, currentMonthOf(view.months));
  return months.map((month): ChartBar => {
    const { segments, high, low } = stack(
      month,
      today.map((series) => ({
        key: series.position.key,
        colour: series.position.colour,
        value: cellValue(monthAt(series, month), mode),
      })),
    );
    const total = totalAt(view, month);
    const figure = mode === "zmiana" ? total.changeMinor : total.balanceMinor;
    return {
      month,
      segments,
      high,
      low,
      dash: mode === "zmiana" && total.changeMinor === null,
      label: `${monthWithYear(month)}: ${barFigure(figure, mode)}`,
    };
  });
}

/**
 * The savings screen's chart (§4.2): the 12 bars of the window ending at `windowEnd` (the current month
 * when `null` or omitted, AC12a), on a scale computed from those 12 bars only (AC12c).
 */
export function savingsChart(view: SavingsView, mode: SavingsMode, plotHeight: number, windowEnd: string | null = null): ChartSeries {
  const bars = savingsBars(view, mode, windowMonths(view.months, windowEnd));
  return { bars, scale: scaleOf(bars, mode, plotHeight) };
}

/** Every month's bar of the savings screen, for the swipe (`ChartStrip`). */
export function savingsStrip(view: SavingsView, mode: SavingsMode, windowEnd: string | null = null): ChartStrip {
  return { bars: savingsBars(view, mode, view.months), first: windowFirst(view.months, windowEnd) };
}

/** A loss on a position's own chart in Zmiana (frames O3c/O3d): the frames' red. */
export const LOSS_COLOUR = "#C2584A";

function positionBars(series: PositionSeries, mode: SavingsMode, months: readonly string[]): ChartBar[] {
  return months.map((month): ChartBar => {
    const cell = monthAt(series, month);
    const value = cellValue(cell, mode);
    const colour = mode === "zmiana" && value !== null && value < 0 ? LOSS_COLOUR : series.position.colour;
    const { segments, high, low } = stack(cell.month, [{ key: series.position.key, colour, value }]);
    return {
      month: cell.month,
      segments,
      high,
      low,
      dash: mode === "zmiana" && cell.changeMinor === null && cell.balance?.state === "value",
      label: `${monthWithYear(cell.month)}: ${value === null && cell.balance?.state !== "value" ? NO_DATA : barFigure(value, mode)}`,
    };
  });
}

function seriesMonths(series: PositionSeries): string[] {
  return series.months.map((cell) => cell.month);
}

/**
 * A position's chart (§4.3): its balances, or its changes with losses in red — the 12 bars of the window
 * ending at `windowEnd` (the current month when `null` or omitted), scaled from those bars only (AC12c).
 */
export function positionChart(series: PositionSeries, mode: SavingsMode, plotHeight: number, windowEnd: string | null = null): ChartSeries {
  const bars = positionBars(series, mode, windowMonths(seriesMonths(series), windowEnd));
  return { bars, scale: scaleOf(bars, mode, plotHeight) };
}

/** Every month's bar of a position's chart, for the swipe (`ChartStrip`). */
export function positionStrip(series: PositionSeries, mode: SavingsMode, windowEnd: string | null = null): ChartStrip {
  const months = seriesMonths(series);
  return { bars: positionBars(series, mode, months), first: windowFirst(months, windowEnd) };
}

/** The index of the window's first month in the history. */
function windowFirst(months: readonly string[], windowEnd: string | null): number {
  return months.indexOf(windowMonths(months, windowEnd)[0] as string);
}

function barFigure(minor: number | null, mode: SavingsMode): string {
  if (minor === null) return NO_FIGURE;
  return mode === "zmiana" ? `zmiana ${formatChange(minor)}` : formatBalance(minor);
}

function scaleOf(bars: readonly ChartBar[], mode: SavingsMode, plotHeight: number): ChartScale {
  const high = Math.max(0, ...bars.map((bar) => bar.high));
  const low = Math.min(0, ...bars.map((bar) => bar.low));
  return chartScale(high, low, mode, plotHeight);
}

// ---------------------------------------------------------------------------
// The line of numbers under a chart (§4.2)
// ---------------------------------------------------------------------------

export interface FigureText {
  text: string;
  tone: Tone;
}

function figureText(prefix: string, minor: number | null): FigureText {
  return { text: `${prefix} ${minor === null ? NO_FIGURE : formatChange(minor)}`, tone: toneOf(minor) };
}

function sumOf(values: readonly (number | null)[]): number | null {
  const present = values.filter((value): value is number => value !== null);
  if (present.length === 0) return null;
  let sum = 0;
  for (const value of present) {
    sum += value;
    if (!Number.isSafeInteger(sum)) throw new Error("savings: a sum left the safe integer range");
  }
  return sum;
}

function averageOf(values: readonly (number | null)[]): number | null {
  const present = values.filter((value): value is number => value !== null);
  const sum = sumOf(present);
  return sum === null ? null : roundDiv(sum, present.length);
}

/** `+20%`: `change` against `base`, whole per cent; `null` when the base is not a positive figure. */
function percentOf(change: number, base: number | null): string | null {
  if (base === null || base <= 0 || !Number.isSafeInteger(change * 100)) return null;
  const percent = roundDiv(change * 100, base);
  return `${percent > 0 ? "+" : percent < 0 ? MINUS_SIGN : ""}${Math.abs(percent)}%`;
}

/**
 * The total balance at the end of the month before `first`: what `first`'s change is measured from.
 * Each position with a change in `first` stood at its balance then minus that change; an item archived
 * in `first` stood at minus its drop. `null` when none did.
 */
function totalBeforeFirst(view: SavingsView, first: string): number | null {
  const values: number[] = [];
  for (const series of view.positions) {
    const cell = monthAt(series, first);
    if (cell.changeMinor !== null && cell.balance?.state === "value") {
      values.push(cell.balance.balanceMinor - cell.changeMinor);
    }
  }
  for (const drop of totalAt(view, first).archiveDrops) values.push(0 - drop.dropMinor);
  return sumOf(values);
}

/** The line's left figure: `W październiku +2 150 zł`, with the year outside the current year
 * (`W październiku 2025 …`). */
function monthFigure(shown: string, current: string, minor: number | null): FigureText {
  return figureText(`${capitalise(inMonth(shown))}${yearSuffix(shown, current)}`, minor);
}

/**
 * Stan's right figure (§4.2 as amended by /pm-cpo 2026-10-25, c2e2d45): the change over the 12 months
 * ending at the shown month, with its per cent — „12 mies. +23 750 zł (+20%)”. It needs the total at the
 * end of the month before those 12 (`totalBeforeFirst` of their first month). With less history before
 * the shown month, the change since the first month with data instead: „od sty 2026 +6 000 zł” — from that
 * month's end to the shown month's, the changes of the months after it; the spec's form gives no per cent,
 * so none is shown. The same for any shown month, today or selected, inside the default window or panned
 * to: the line never depends on the window.
 */
function stanFigure(view: SavingsView, shown: string): FigureText {
  const months = view.months;
  const at = months.indexOf(shown);
  if (at < 0) throw new Error(`savings: ${shown} is not one of the view's months`);
  const start = at - (SAVINGS_MONTH_COUNT - 1);
  if (start >= 0) {
    const base = totalBeforeFirst(view, months[start] as string);
    if (base !== null) {
      const change = sumOf(months.slice(start, at + 1).map((month) => totalAt(view, month).changeMinor));
      const percent = change === null ? null : percentOf(change, base);
      const text = `12 mies. ${change === null ? NO_FIGURE : formatChange(change)}${percent === null ? "" : ` (${percent})`}`;
      return { text, tone: toneOf(change) };
    }
  }
  const span = months.slice(Math.max(0, start), at + 1);
  const firstWithData = span.findIndex((month) => totalAt(view, month).balanceMinor !== null);
  if (firstWithData < 0) return { text: `12 mies. ${NO_FIGURE}`, tone: "none" };
  const change = sumOf(span.slice(firstWithData + 1).map((month) => totalAt(view, month).changeMinor));
  return figureText(`od ${shortMonthWithYear(span[firstWithData] as string)}`, change);
}

/** Zmiana's monthly average: over the months with a change among the last 12 to the current month — the
 * line's statistic before panning existed, which neither the window nor the shown month moves. */
function averageFigure(changes: readonly (number | null)[]): FigureText {
  const average = averageOf(changes);
  return { text: `Średnio ${average === null ? NO_FIGURE : formatChange(average)} / mies.`, tone: toneOf(average) };
}

/**
 * The savings screen's line under the chart (§4.2, frames O2–O2d, O2e), never following the panned window.
 * Stan: the shown month's change and `stanFigure`. Zmiana: the shown month's change and `averageFigure`.
 */
export function savingsNumbers(view: SavingsView, mode: SavingsMode, shown: string): [FigureText, FigureText] {
  const current = currentMonthOf(view.months);
  const left = monthFigure(shown, current, totalAt(view, shown).changeMinor);
  if (mode === "zmiana") {
    return [left, averageFigure(windowMonths(view.months, null).map((month) => totalAt(view, month).changeMinor))];
  }
  return [left, stanFigure(view, shown)];
}

/** A position's line under its chart (§4.3): Zmiana only, as frames O3c/O3d; frames O3/O3b have none. */
export function positionNumbers(series: PositionSeries, mode: SavingsMode, shown: string): [FigureText, FigureText] | null {
  if (mode !== "zmiana") return null;
  const months = seriesMonths(series);
  const left = monthFigure(shown, currentMonthOf(months), monthAt(series, shown).changeMinor);
  return [left, averageFigure(windowMonths(months, null).map((month) => monthAt(series, month).changeMinor))];
}

/** The brief's line under the chart in Zmiana for an archive month among the window's bars (S1
 * `archiveDrops`): „WrzosBank EKO zarchiwizowana w marcu: −11 550 zł”. It explains a bar that does not add
 * up to its total, so it follows the window (the current one when `windowEnd` is `null` or omitted). */
export function archiveDropLines(view: SavingsView, mode: SavingsMode, windowEnd: string | null = null): string[] {
  if (mode !== "zmiana") return [];
  return windowMonths(view.months, windowEnd).flatMap((month) =>
    totalAt(view, month).archiveDrops.map((drop) => `${drop.name} zarchiwizowana ${inMonth(month)}: ${formatChange(drop.dropMinor)}`),
  );
}

// ---------------------------------------------------------------------------
// The savings screen's header, list and interest (§4.2)
// ---------------------------------------------------------------------------

export interface SavingsHeader {
  /** The big figure: the total balance, or in Zmiana with a month selected its total change (O2d). */
  figure: string;
  chip: FigureText;
  /** `dziś · w październiku`, `na koniec lipca · w miesiącu`, `w kwietniu 2026 · razem wszystkie pozycje`. */
  description: string;
  /** „bez pozycji w innej walucie” when a position is left out of the sums. */
  incomplete: string | null;
}

export function savingsHeader(view: SavingsView, mode: SavingsMode, selected: string | null): SavingsHeader {
  const current = view.months[view.months.length - 1] as string;
  const shown = selected ?? current;
  const total = totalAt(view, shown);
  const incomplete = total.incomplete ? INCOMPLETE_LINE : null;
  if (mode === "zmiana" && selected !== null) {
    const when = `${inMonth(shown)} ${shown.slice(0, 4)}${shown === current ? " (do dziś)" : ""}`;
    return {
      figure: total.changeMinor === null ? NO_FIGURE : formatChange(total.changeMinor),
      chip: { text: "zmiana", tone: "gain" },
      description: `${when} · razem wszystkie pozycje`,
      incomplete,
    };
  }
  const chip: FigureText = {
    text: total.changeMinor === null ? NO_FIGURE : formatChange(total.changeMinor),
    tone: toneOf(total.changeMinor),
  };
  const description =
    selected === null
      ? metaLine(["dziś", inMonth(current)])
      : shown === current
        ? metaLine(["na dziś", "w miesiącu"])
        : metaLine([`na koniec ${monthGenitive(shown)}${yearSuffix(shown, current)}`, "w miesiącu"]);
  return {
    figure: total.balanceMinor === null ? NO_FIGURE : formatBalance(total.balanceMinor),
    chip,
    description,
    incomplete,
  };
}

/** `POZYCJE · DZIŚ`, `POZYCJE · NA KONIEC LIPCA`, `POZYCJE · ZMIANA W PAŹDZIERNIKU (DO DZIŚ)`; a month
 * outside the current year with its year, `POZYCJE · NA KONIEC PAŹDZIERNIKA 2025` (`yearSuffix`). */
export function listTitle(view: SavingsView, mode: SavingsMode, selected: string | null): string {
  const current = view.months[view.months.length - 1] as string;
  const shown = selected ?? current;
  const year = yearSuffix(shown, current);
  if (mode === "zmiana") {
    return `POZYCJE · ZMIANA ${inMonth(shown).toUpperCase()}${year}${shown === current ? " (DO DZIŚ)" : ""}`;
  }
  if (selected === null) return "POZYCJE · DZIŚ";
  return shown === current ? "POZYCJE · NA DZIŚ" : `POZYCJE · NA KONIEC ${monthGenitive(shown).toUpperCase()}${year}`;
}

const SOURCE: Record<PositionSeries["position"]["kind"], string> = { manual: "ręcznie", statement: "plik XML" };

/** wpłaty, wypłaty, odsetki, inne (§4.1), the ones that moved: `wpłaty +800 · odsetki +200`. */
export function partsText(parts: ChangeParts): string {
  return metaLine(partsList(parts));
}

/** The month's parts one by one, for `metaLine`; „bez operacji” when nothing moved. */
function partsList(parts: ChangeParts): string[] {
  const named: [string, number][] = [
    ["wpłaty", parts.depositsMinor],
    ["wypłaty", parts.withdrawalsMinor],
    ["odsetki", parts.interestMinor],
    ["inne", parts.otherMinor],
  ];
  const moved = named.filter(([, minor]) => roundDiv(minor, 100) !== 0);
  return moved.length === 0 ? ["bez operacji"] : moved.map(([name, minor]) => `${name} ${signedWhole(minor)}`);
}

/** AC4a: `do wyciągu z 3.10`, when the shown month's balance carries from the newest upload. */
function carriedText(cell: PositionMonth): string | null {
  return cell.balance !== null && "carriedFrom" in cell.balance && cell.balance.carriedFrom !== null
    ? together("do wyciągu z", dayMonth(cell.balance.carriedFrom))
    : null;
}

/** AC4b: „saldo nie zgadza się z wyciągiem z {date}”, under the position's name. */
export function mismatchText(series: PositionSeries): string | null {
  return series.mismatch === null ? null : together("saldo nie zgadza się z wyciągiem z", dayMonth(series.mismatch.balanceAsOf));
}

export interface PositionRow {
  key: string;
  /** `manual_items.id` or `accounts.id`: the detail's address. */
  id: string;
  kind: PositionSeries["position"]["kind"];
  colour: string;
  name: string;
  /** The second line. */
  meta: string;
  /** AC4b, a third line in the warning colour; `null` when the uploads agree. */
  warning: string | null;
  /** The amount, „brak danych”, „—”, or `null` for a position whose sum cannot be given (mixed). */
  amount: string | null;
  tone: Tone;
  /** The quiet „do aktualizacji” dot after the name, as on Home (today only). */
  stale: boolean;
}

/**
 * The list's order in the shown month (§4.2 „Order”, AC2a; task S3, #162): by month-end balance in
 * `shown`, largest first; every position without a balance that month last — „brak danych”, an
 * archived item's omitted months, and a position in S1's `mixed` state, which has no balance to rank
 * by; ties, and the order among the positions without a balance, by the colour order
 * (`position.colourIndex`, `positions.ts`). It takes no mode: Stan and Zmiana list the same order, so
 * the switch never reorders rows.
 *
 * A new array; `view.positions` is not touched. That array stays the display order S1 built, and it
 * alone is what `savingsChart` stacks, so the chart's stack is the same in every bar and never follows
 * this per-month order (§4.2: „the list's sort must not reorder the stack”).
 */
export function listOrder(view: SavingsView, shown: string): PositionSeries[] {
  const ranked = view.positions.map((series) => {
    const balance = monthAt(series, shown).balance;
    return { series, balance: balance !== null && balance.state === "value" ? balance.balanceMinor : null };
  });
  ranked.sort((a, b) => {
    if (a.balance !== null && b.balance !== null && a.balance !== b.balance) return b.balance - a.balance;
    if (a.balance !== null && b.balance === null) return -1;
    if (a.balance === null && b.balance !== null) return 1;
    return a.series.position.colourIndex - b.series.position.colourIndex;
  });
  return ranked.map(({ series }) => series);
}

/**
 * The list of the shown month (§4.2, AC2, AC7, AC14): every position in the list's order (`listOrder`,
 * AC2a), except an archived item in or after its archive month, which is omitted (AC8; never in „today”).
 */
export function positionRows(
  view: SavingsView,
  mode: SavingsMode,
  selected: string | null,
  staleKeys: ReadonlySet<string>,
): PositionRow[] {
  const current = view.months[view.months.length - 1] as string;
  const shown = selected ?? current;
  const rows: PositionRow[] = [];
  for (const series of listOrder(view, shown)) {
    const cell = monthAt(series, shown);
    if (cell.balance?.state === "omitted") continue;
    const { key, id, kind, colour, name } = series.position;
    const base = {
      key,
      id,
      kind,
      colour,
      name,
      warning: mismatchText(series),
      stale: shown === current && staleKeys.has(key),
    };
    if (series.currency === "mixed") {
      rows.push({ ...base, meta: MIXED_LINE, amount: null, tone: "none" });
      continue;
    }
    const balance = cell.balance;
    if (balance === null || balance.state !== "value") {
      rows.push({ ...base, meta: SOURCE[kind], amount: NO_DATA, tone: "none" });
      continue;
    }
    const carried = carriedText(cell);
    if (mode === "stan") {
      const parts = [SOURCE[kind]];
      if ("entryAsOf" in balance) parts.push(together("stan z", dayMonth(balance.entryAsOf)));
      if (cell.changeMinor !== null) parts.push(`w miesiącu ${formatChange(cell.changeMinor)}`);
      if (carried !== null) parts.push(carried);
      rows.push({ ...base, meta: metaLine(parts), amount: formatBalance(balance.balanceMinor), tone: "none" });
      continue;
    }
    let meta: string;
    if ("entryAsOf" in balance) {
      const updatedInMonth = balance.entryAsOf.slice(0, 7) === shown;
      meta = metaLine([SOURCE[kind], `${together("aktualizacja", dayMonth(balance.entryAsOf))}${updatedInMonth ? "" : " — bez zmiany"}`]);
    } else {
      meta = metaLine([...(cell.parts === null ? [SOURCE[kind]] : partsList(cell.parts)), ...(carried === null ? [] : [carried])]);
    }
    rows.push({
      ...base,
      meta,
      amount: cell.changeMinor === null ? NO_FIGURE : formatChange(cell.changeMinor),
      tone: toneOf(cell.changeMinor),
    });
  }
  return rows;
}

/** „Razem” (Stan) or „Razem zmiana” (Zmiana) and its figure. */
export function listTotal(view: SavingsView, mode: SavingsMode, selected: string | null): { label: string; amount: string } {
  const current = view.months[view.months.length - 1] as string;
  const total = totalAt(view, selected ?? current);
  if (mode === "zmiana") {
    return { label: "Razem zmiana", amount: total.changeMinor === null ? NO_FIGURE : formatChange(total.changeMinor) };
  }
  return { label: "Razem", amount: total.balanceMinor === null ? NO_FIGURE : formatBalance(total.balanceMinor) };
}

export interface InterestView {
  rows: { label: string; amount: FigureText }[];
  note: string;
}

/**
 * The interest section (§4.2, AC15): statement accounts only, in the shown month and from January to
 * it; `null` without a statement account (no section). No interest rows read „+0 zł”.
 */
export function interestSection(view: SavingsView, selected: string | null): InterestView | null {
  if (!view.hasStatementAccounts) return null;
  const current = view.months[view.months.length - 1] as string;
  const shown = selected ?? current;
  const total = totalAt(view, shown);
  const amount = (minor: number | null): FigureText =>
    minor === null ? { text: NO_FIGURE, tone: "none" } : { text: formatChange(minor, true), tone: minor < 0 ? "loss" : "gain" };
  const january = `${shown.slice(0, 4)}-01`;
  const yearLabel =
    shown === current ? "Od początku roku" : shown === january ? "Styczeń" : `Styczeń–${monthNominative(shown)}`;
  return {
    rows: [
      // The month's label carries its year outside the current year (`yearSuffix`, spec 2a8a584); the
      // year-to-date label stays as it was.
      { label: `${capitalise(inMonth(shown))}${yearSuffix(shown, current)}`, amount: amount(total.interestMonthMinor) },
      { label: yearLabel, amount: amount(total.interestYearToDateMinor) },
    ],
    note: "Tylko konta z wyciągów — z wierszy odsetek w wyciągach, po podatku. Pozycje ręczne bez odsetek.",
  };
}

// ---------------------------------------------------------------------------
// A position's detail (§4.3)
// ---------------------------------------------------------------------------

export interface PositionHeader {
  colour: string;
  name: string;
  /** Today's month-end balance; „brak danych” or „—” when there is none. */
  balance: string;
  /** `ręcznie · ostatni stan z 15.10`, `plik XML · stan na 3.10 · saldo z wyciągu`. */
  source: string;
  warning: string | null;
}

export function positionHeader(series: PositionSeries): PositionHeader {
  const today = series.months[series.months.length - 1] as PositionMonth;
  const { colour, name, kind } = series.position;
  let balance: string;
  // An archived item has no balance today (AC8): the source line says it was archived.
  if (series.currency === "mixed" || today.balance?.state === "omitted") balance = NO_FIGURE;
  else if (today.balance?.state === "value") balance = formatBalance(today.balance.balanceMinor);
  else balance = NO_DATA;

  let source: string;
  if (series.currency === "mixed") source = MIXED_LINE;
  else if (kind === "manual") {
    if (series.archivedMonth !== null) source = metaLine(["ręcznie", `zarchiwizowana ${inMonth(series.archivedMonth)}`]);
    else source = metaLine(["ręcznie", series.latestEntry === null ? "brak wpisów" : together("ostatni stan z", dayMonth(series.latestEntry.asOf))]);
  } else {
    source =
      series.newestUpload === null
        ? "plik XML"
        : metaLine(["plik XML", together("stan na", dayMonth(series.newestUpload.balanceAsOf)), "saldo z wyciągu"]);
  }
  return { colour, name, balance, source, warning: mismatchText(series) };
}

export interface MonthRow {
  month: string;
  /** `Październik · dziś`, `Wrzesień`. */
  title: string;
  meta: string;
  balance: string;
  change: FigureText;
  /** AC19: a statement month opens Transakcje filtered by the account and the month. */
  transactionsHref: string | null;
}

/** AC19: `/transakcje?miesiac=YYYY-MM&konto=<uuid>&zakres=miesiac` (`src/lib/transakcje/query.ts`). */
export function monthTransactionsHref(accountId: string, month: string): string {
  return `/transakcje?miesiac=${month}&konto=${encodeURIComponent(accountId)}&zakres=miesiac`;
}

/** „Transakcje” (§4.3): the same without `zakres`, every month of the account from the given one. */
export function allTransactionsHref(accountId: string, month: string): string {
  return `/transakcje?miesiac=${month}&konto=${encodeURIComponent(accountId)}`;
}

/**
 * „Miesiąc po miesiącu” (§4.3, AC18): the months with a balance, newest first. `before` is
 * „brak danych przed {miesiącem}” when the chart's oldest months have no data (a shorter history).
 */
export function monthRows(series: PositionSeries): { rows: MonthRow[]; before: string | null } {
  const current = series.months[series.months.length - 1] as PositionMonth;
  if (series.currency === "mixed") return { rows: [], before: null };
  const rows: MonthRow[] = [];
  for (const cell of [...series.months].reverse()) {
    const balance = cell.balance;
    if (balance === null || balance.state !== "value") continue;
    const isCurrent = cell.month === current.month;
    // `Październik 2025` outside the current year (`yearSuffix`, spec 2a8a584): the list spans the history.
    const name = `${capitalise(monthNominative(cell.month))}${yearSuffix(cell.month, current.month)}`;
    let meta: string;
    let transactionsHref: string | null = null;
    if ("entryAsOf" in balance) {
      if (balance.entryAsOf.slice(0, 7) === cell.month) {
        meta = isCurrent
          ? together("ostatnia aktualizacja:", dayMonth(balance.entryAsOf))
          : together("ostatnia aktualizacja w miesiącu:", dayMonth(balance.entryAsOf));
      } else {
        meta = `bez aktualizacji — ${together("stan z", dayMonth(balance.entryAsOf))}`;
      }
    } else {
      const carried = carriedText(cell);
      meta = metaLine([...(cell.parts === null ? ["plik XML"] : partsList(cell.parts)), ...(carried === null ? [] : [carried])]);
      transactionsHref = monthTransactionsHref(series.position.id, cell.month);
    }
    rows.push({
      month: cell.month,
      title: isCurrent ? `${name} · dziś` : name,
      meta,
      balance: formatBalance(balance.balanceMinor),
      change: { text: cell.changeMinor === null ? NO_FIGURE : formatChange(cell.changeMinor), tone: toneOf(cell.changeMinor) },
      transactionsHref,
    });
  }
  const oldest = series.months[0] as PositionMonth;
  const firstWithData = series.months.find((cell) => cell.balance?.state === "value");
  const before =
    oldest.balance?.state === "no-data" && firstWithData !== undefined ? `brak danych ${beforeMonth(firstWithData.month)}` : null;
  return { rows, before };
}

/** How many of „Miesiąc po miesiącu”'s rows show before „Pokaż wcześniejsze miesiące” (§4.3). */
export const MONTH_ROWS_SHOWN = 7;
