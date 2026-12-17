/**
 * Months and days as the app names them (step 1.4 of
 * .ai/specs/2026-09-29-job1-close-the-month.md, §4.2 and AC8).
 *
 * A month is a `YYYY-MM` string (a "month key"), a day is `YYYY-MM-DD`. Both
 * compare correctly as plain strings, which is why nothing here uses a `Date`
 * except to read the clock in `Europe/Warsaw`.
 *
 * Dependency-free with no I/O (AGENTS.md, "Domain logic goes in
 * supabase/functions/_shared/"). There is no clock: `now` is an input, so that
 * "the current month" is decided by the caller and a test can put it anywhere.
 * The one non-trivial thing is the time zone (spec §4, "Time zone"): at 00:30
 * Warsaw on 1 October, September is already over, and a server running in UTC
 * would still think it is September.
 *
 * Polish names are written out, not taken from `Intl`: the output must be the
 * same in Deno, in Node and in the browser, and the nominative and genitive
 * forms need care that ICU builds do not all share.
 */

/** The first month the app holds (D19, AC8). */
export const FIRST_MONTH = "2026-01";

/** The zone every "today" and "current month" is read in (spec §4). */
export const APP_TIME_ZONE = "Europe/Warsaw";

const MONTH_PATTERN = /^(\d{4})-(0[1-9]|1[0-2])$/;
const DAY_PATTERN = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

/** Nominative, capitalised: the name in the month switcher. */
const MONTH_NAMES = [
  "Styczeń",
  "Luty",
  "Marzec",
  "Kwiecień",
  "Maj",
  "Czerwiec",
  "Lipiec",
  "Sierpień",
  "Wrzesień",
  "Październik",
  "Listopad",
  "Grudzień",
] as const;

/** The three-letter forms used in a day header ("15 WRZ"). */
const MONTH_ABBREVIATIONS = [
  "sty",
  "lut",
  "mar",
  "kwi",
  "maj",
  "cze",
  "lip",
  "sie",
  "wrz",
  "paź",
  "lis",
  "gru",
] as const;

/** Indexed by `Date#getUTCDay()`: Sunday is 0. */
const WEEKDAY_NAMES = [
  "niedziela",
  "poniedziałek",
  "wtorek",
  "środa",
  "czwartek",
  "piątek",
  "sobota",
] as const;

export function isMonthKey(value: unknown): value is string {
  return typeof value === "string" && MONTH_PATTERN.test(value);
}

/** `YYYY-MM-DD` of the instant in Warsaw, whatever zone the machine runs in. */
export function warsawDate(now: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: APP_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value;
  const year = part("year");
  const month = part("month");
  const day = part("day");
  if (!year || !month || !day) throw new Error("calendar: could not read the Warsaw date");
  return `${year}-${month}-${day}`;
}

/**
 * `YYYY-MM-DD` of the last day of the month before the one that contains "today" in Warsaw: the
 * default "Stan na" of a manual balance and the date an item must have an entry on or after to
 * count as up to date (manual-balances spec AC6, AC15, AC19).
 */
export function lastDayOfPreviousMonth(now: Date): string {
  const today = warsawDate(now);
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  // Day 0 of this month is the last day of the previous one; UTC arithmetic on the three numbers,
  // so no zone can move it.
  const last = new Date(Date.UTC(year, month - 1, 0));
  return `${String(last.getUTCFullYear()).padStart(4, "0")}-${String(last.getUTCMonth() + 1).padStart(2, "0")}-${String(last.getUTCDate()).padStart(2, "0")}`;
}

/** The month that contains "today" in Warsaw. The last month "›" can reach. */
export function currentMonthKey(now: Date): string {
  return warsawDate(now).slice(0, 7);
}

function parseMonth(month: string): { year: number; monthIndex: number } {
  const match = MONTH_PATTERN.exec(month);
  if (!match) throw new Error(`calendar: not a month key: ${month}`);
  return { year: Number(match[1]), monthIndex: Number(match[2]) - 1 };
}

function monthKeyOf(year: number, monthIndex: number): string {
  return `${String(year).padStart(4, "0")}-${String(monthIndex + 1).padStart(2, "0")}`;
}

/** The month `delta` months from `month`, by calendar arithmetic. */
export function shiftMonth(month: string, delta: number): string {
  const { year, monthIndex } = parseMonth(month);
  const total = year * 12 + monthIndex + delta;
  return monthKeyOf(Math.floor(total / 12), ((total % 12) + 12) % 12);
}

/**
 * The days of a month as a half-open range of resolved dates: `from` is its
 * first day and `toExclusive` the first day of the next month. Half-open so a
 * caller never has to know how long the month is (AC9 filters on
 * `transaction_date_resolved`, a `date`).
 */
export function monthRange(month: string): { from: string; toExclusive: string } {
  parseMonth(month);
  return { from: `${month}-01`, toExclusive: `${shiftMonth(month, 1)}-01` };
}

/** AC8: "‹" is off on January 2026. */
export function canGoBack(month: string): boolean {
  parseMonth(month);
  return month > FIRST_MONTH;
}

/** AC8: "›" is off on the current month, in Warsaw. */
export function canGoForward(month: string, now: Date): boolean {
  parseMonth(month);
  return month < currentMonthKey(now);
}

/**
 * The month a request should show. Anything that is not a month key, and any
 * month outside the reachable range, is pulled inside it: a hand-typed
 * `?miesiac=2027-03` shows the current month and a `?miesiac=2025-11` shows
 * January 2026, so the switcher's limits (AC8) hold for a URL as well as for a
 * tap. An absent value is the current month.
 */
export function resolveMonth(requested: string | null | undefined, now: Date): string {
  const current = currentMonthKey(now);
  if (!isMonthKey(requested)) return current;
  if (requested > current) return current;
  if (requested < FIRST_MONTH) return FIRST_MONTH;
  return requested;
}

/** `Wrzesień 2026`: the switcher's label (§4.2). */
export function monthLabel(month: string): string {
  const { year, monthIndex } = parseMonth(month);
  return `${MONTH_NAMES[monthIndex]} ${year}`;
}

/**
 * A day header's date, as drawn in the frames: `PONIEDZIAŁEK · 15 WRZ`. The
 * weekday comes from the calendar date itself (UTC arithmetic on the three
 * numbers), so no zone can move it.
 */
export function dayLabel(day: string): string {
  const match = DAY_PATTERN.exec(day);
  if (!match) throw new Error(`calendar: not a day: ${day}`);
  const [year, month, date] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const weekday = WEEKDAY_NAMES[new Date(Date.UTC(year, month - 1, date)).getUTCDay()];
  return `${weekday} · ${date} ${MONTH_ABBREVIATIONS[month - 1]}`.toUpperCase();
}

/**
 * A date without its weekday, as the category drawer's summary draws it:
 * `15 wrz`. The same three-letter forms as a day header.
 */
export function shortDateLabel(day: string): string {
  const match = DAY_PATTERN.exec(day);
  if (!match) throw new Error(`calendar: not a day: ${day}`);
  return `${Number(match[3])} ${MONTH_ABBREVIATIONS[Number(match[2]) - 1]}`;
}
