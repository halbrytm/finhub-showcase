import {
  CASH_ACCOUNT,
  NO_FILTERS,
  selectedAccounts,
  selectedCategories,
  type ListFilters,
} from "@shared/transactions/filter.ts";
import { isMonthKey, monthRange, resolveMonth, warsawDate } from "@shared/calendar.ts";
import { MONTH_PARAM } from "@/lib/selected-month";

// The address of a Transakcje view: which month, which search and filters, and which sort. It
// lives in the URL (`/transakcje?miesiac=2026-09&q=biedronka&bez=1&sort=kategorie`), so that a
// filtered month is a link, survives a reload and can be tested by opening it, and so that the
// server renders exactly the state the address names.
//
// The selected month is the `miesiac` parameter, and Miesiąc reads the same one (spec §4.2, AC6).
// A cookie would have made "shared" true by default, but it is state a URL does not show: a link
// would open on whatever month the last visit left, and a test could not open a month directly.
// The cost of the URL is that the tab bar has to carry `miesiac` when it switches screens; that
// belongs to the step that builds the second screen (4.2).
//
// The transaction list spec (2026-10-13, §4.1) widens it: `konto` and `kategoria` may repeat,
// and `kierunek`, `komentarz`, `od`/`do`, `sort` and `zakres` are new. Every address that opened
// something before opens the same rows now; `widok=kategorie` is read as `sort=kategorie`.

/** The address parameter of "Zmieniono po zamknięciu". */
export const CHANGED_PARAM = "zmienione";

/** The address parameter of the own-transfer gaps filter (sosna spec AC36): only the month's rows
 * that are gaps (`_shared/pairs/gaps.ts`). Same mechanism as `zmienione`: an id set, read on the
 * server and intersected with the month's rows. */
export const GAPS_PARAM = "bez-pary";

/** The address parameter of the one-month mode (spec §4.3), and its one value. */
export const RANGE_PARAM = "zakres";
const ONE_MONTH = "miesiac";

export type Params = Record<string, string | string[] | undefined>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function single(params: Params, name: string): string | undefined {
  const value = params[name];
  return Array.isArray(value) ? value[0] : value;
}

/** Every value of a name, in the order given. A name that is absent has none. */
function all(params: Params, name: string): string[] {
  const value = params[name];
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

/**
 * The parameters of a request as `parseListQuery` reads them, keeping **every** value of a name.
 * `Object.fromEntries(searchParams)` keeps one per name — the last — so `konto=a&konto=b` would
 * have read as `b` alone (transaction list spec §4.1, AC33). The route handlers use this instead.
 */
export function paramsOf(searchParams: URLSearchParams): Params {
  const params: Params = {};
  for (const name of new Set(searchParams.keys())) {
    const values = searchParams.getAll(name);
    params[name] = values.length === 1 ? values[0] : values;
  }
  return params;
}

/** The sorts of the list (spec §4.6). Chronological is the default, and is the address with no
 * `sort` at all. The other three show one month (§4.3): `sort=kategorie` (today's „Wg kategorii"),
 * `sort=kwota-malejaco` and `sort=kwota-rosnaco` (unsigned amount, largest and smallest first). */
export type ListSort = "chronologicznie" | "kategorie" | "kwota-malejaco" | "kwota-rosnaco";

export const DEFAULT_SORT: ListSort = "chronologicznie";

const SORTS: readonly ListSort[] = ["kategorie", "kwota-malejaco", "kwota-rosnaco"];

/** `kierunek` in the address and the direction it names (spec §4.5). */
const DIRECTIONS = { wydatki: "debit", wplywy: "credit" } as const;

export interface ListQuery {
  /** `YYYY-MM`, already inside the reachable range (AC8). */
  month: string;
  filters: ListFilters;
  sort: ListSort;
  /** `zakres=miesiac`: the list shows the selected month only, whatever the sort (spec §4.3).
   * Every link from Miesiąc sets it. */
  oneMonth: boolean;
  /** `zmienione=1`: only what was inserted or changed after the month was closed (soft close, AC8).
   * Applies to a closed month; a month that is open ignores it. */
  changed?: boolean;
  /** `bez-pary=1`: only the month's own-transfer gaps (sosna spec AC36). Applies to any month. */
  gaps?: boolean;
}

/**
 * A złoty amount as the address writes it, as integer grosze: digits, then optionally a comma or a
 * dot and one or two decimals; spaces anywhere are ignored („1 000" = 1000). Anything else — and
 * an amount too large to hold exactly — is `null`.
 *
 * Done on the digits as text, the whole part followed by the decimals padded to two, never through
 * a float (AGENTS.md: money is never a float).
 */
export function parseZloty(text: string | undefined): number | null {
  if (text === undefined) return null;
  const match = /^(\d{1,12})(?:[.,](\d{1,2}))?$/.exec(text.replace(/\s+/g, ""));
  if (match === null) return null;
  return Number(`${match[1]}${(match[2] ?? "").padEnd(2, "0")}`);
}

/** Integer grosze as the address writes them: złoty with a dot and no trailing zeros (`100`,
 * `100.5`, `0.05`). The one canonical form, which `parseZloty` reads back to the same grosze.
 * `null` for anything that is not a non-negative integer. */
export function formatZloty(minor: number): string | null {
  if (!Number.isSafeInteger(minor) || minor < 0) return null;
  const digits = String(minor).padStart(3, "0");
  const whole = digits.slice(0, -2);
  const decimals = digits.slice(-2).replace(/0+$/, "");
  return decimals === "" ? whole : `${whole}.${decimals}`;
}

/** Reads the address. Anything malformed is ignored rather than refused: a hand-edited URL
 * shows a sensible list, never an error page. `now` decides "the current month" (Warsaw). */
export function parseListQuery(params: Params, now: Date): ListQuery {
  const accounts = new Set<string>();
  for (const value of all(params, "konto")) {
    // "Gotówka" is not an account row and has no uuid: it is its own value (AC52).
    if (value === CASH_ACCOUNT || UUID.test(value)) accounts.add(value);
  }
  const categories = new Set<string>();
  for (const value of all(params, "kategoria")) {
    if (UUID.test(value)) categories.add(value);
  }
  const direction = single(params, "kierunek");
  const sort = single(params, "sort");
  return {
    month: resolveMonth(single(params, MONTH_PARAM), now),
    filters: {
      ...NO_FILTERS,
      query: single(params, "q") ?? "",
      uncategorised: single(params, "bez") === "1",
      // The single-value fields stay `null`: the sets carry the selection.
      accounts: [...accounts],
      categories: [...categories],
      ownOnly: single(params, "wlasne") === "1",
      direction:
        direction === "wydatki" || direction === "wplywy" ? DIRECTIONS[direction] : NO_FILTERS.direction,
      fromMinor: parseZloty(single(params, "od")),
      toMinor: parseZloty(single(params, "do")),
      withComment: single(params, "komentarz") === "1",
    },
    // The old `widok=kategorie` reads as `sort=kategorie`; a valid `sort` wins over it.
    sort:
      SORTS.find((entry) => entry === sort) ??
      (single(params, "widok") === "kategorie" ? "kategorie" : DEFAULT_SORT),
    oneMonth: single(params, RANGE_PARAM) === ONE_MONTH,
    changed: single(params, CHANGED_PARAM) === "1",
    gaps: single(params, GAPS_PARAM) === "1",
  };
}

/**
 * Whether the list shows one month only (spec §4.3) rather than the stream: a sort other than
 * chronological, `zakres=miesiac`, `bez-pary=1`, or `zmienione=1` on a closed month (`closed`: the
 * month `query.month` is closed). On an open month `zmienione=1` is ignored, as the page ignores it.
 */
export function isOneMonth(query: ListQuery, closed: boolean): boolean {
  return (
    query.sort !== DEFAULT_SORT || query.oneMonth || query.gaps === true || (query.changed === true && closed)
  );
}

/** `YYYY-MM-DD` of the day `delta` days from `day`, by calendar arithmetic on the three numbers
 * (UTC, so no zone can move it; `setUTCFullYear`, so a two-digit year is not read as 19xx). */
export function shiftDay(day: string, delta: number): string {
  const [year, month, date] = day.split("-").map(Number) as [number, number, number];
  const shifted = new Date(0);
  shifted.setUTCFullYear(year, month - 1, date + delta);
  return shifted.toISOString().slice(0, 10);
}

/**
 * The newest day the stream opens on (spec §4.2): the last day of the month the address names, or,
 * when it names none, today in Warsaw (never a UTC date: between 00:00 and 02:00 Warsaw time the
 * UTC date is still yesterday). An address whose `miesiac` is not a month key names none.
 */
export function openingDay(params: Params, now: Date): string {
  const requested = single(params, MONTH_PARAM);
  if (!isMonthKey(requested)) return warsawDate(now);
  return shiftDay(monthRange(resolveMonth(requested, now)).toExclusive, -1);
}

/** The address of a view, without the leading `?`. Parameters that are off are left out, so
 * the plain month is `miesiac=2026-09` and nothing else.
 *
 * The canonical form, in this order: `miesiac`, `q`, `bez`, `konto` (once per account, sorted),
 * `kategoria` (once per category, sorted), `kierunek=wydatki|wplywy`, `od`, `do` (złoty with a dot,
 * no trailing zeros: `100`, `100.5`), `komentarz=1`, `wlasne=1`, `sort`, `zakres=miesiac`,
 * `zmienione=1`, `bez-pary=1`. A selection is the set and the single compatibility value of
 * `ListFilters` together, de-duplicated. `widok` is never written. */
export function serialiseListQuery({
  month,
  filters,
  sort,
  oneMonth,
  changed,
  gaps,
}: ListQuery): URLSearchParams {
  const search = new URLSearchParams();
  search.set(MONTH_PARAM, month);
  if (filters.query.trim() !== "") search.set("q", filters.query);
  if (filters.uncategorised) search.set("bez", "1");
  for (const account of [...selectedAccounts(filters)].sort()) search.append("konto", account);
  for (const category of [...selectedCategories(filters)].sort()) search.append("kategoria", category);
  if (filters.direction === "debit") search.set("kierunek", "wydatki");
  if (filters.direction === "credit") search.set("kierunek", "wplywy");
  const from = filters.fromMinor === null ? null : formatZloty(filters.fromMinor);
  if (from !== null) search.set("od", from);
  const to = filters.toMinor === null ? null : formatZloty(filters.toMinor);
  if (to !== null) search.set("do", to);
  if (filters.withComment) search.set("komentarz", "1");
  if (filters.ownOnly) search.set("wlasne", "1");
  if (sort !== DEFAULT_SORT) search.set("sort", sort);
  if (oneMonth) search.set(RANGE_PARAM, ONE_MONTH);
  if (changed === true) search.set(CHANGED_PARAM, "1");
  if (gaps === true) search.set(GAPS_PARAM, "1");
  return search;
}
