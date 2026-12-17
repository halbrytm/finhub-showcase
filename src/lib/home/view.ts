import { dayLabel, warsawDate } from "@shared/calendar.ts";
import { isManualStale } from "@shared/manual/balances.ts";
import { monthGenitive } from "@shared/month/labels.ts";
import {
  CURRENCY_SEPARATOR,
  MINUS_SIGN,
  currencySymbol,
  formatMagnitude,
} from "@shared/money.ts";
import { polishPlural } from "@shared/plural.ts";
import { instantMicros } from "@shared/seen/instant.ts";
import { headerSyncTime, type BalanceNote } from "@shared/health/syncBanner.ts";
import { compareNames } from "@shared/text/names.ts";
import { nextSyncAfter } from "@shared/schedule/sync.ts";
import { accountColour, accountLabel, bankLabel, type AccountColour } from "@/lib/transakcje/accounts";
import { buildRows, dayNetOf, UNAVAILABLE, type DayNetView, type RowView } from "@/lib/transakcje/view";
import type { ManualGroup } from "@/lib/manual/form";
import type { UploadedAccountView } from "@/lib/sosna/accounts";
import type {
  AccountRecordWithBalances,
  BalanceRecord,
  ConnectionRecord,
  HomeData,
  ManualItemRecord,
} from "./data";

// From what Home read to what Home draws. Money is formatted here, on the server, by
// `_shared/money.ts`; no client code does arithmetic on an amount.

const TIME_FORMAT = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Warsaw",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** `7:05`, `13:00` on the Warsaw clock: no leading zero on the hour (spec §4.1). */
export function warsawTime(instant: Date): string {
  return TIME_FORMAT.format(instant).replace(/^0/, "");
}

// ---------------------------------------------------------------------------
// Header (spec §4.1, AC9)
// ---------------------------------------------------------------------------

export interface HeaderView {
  /** `wtorek, 29 września`. */
  date: string;
  /** `Zsynchronizowano 7:05 · następna 13:00` (`wczoraj 20:00` for a sync of another day), or the "not yet" form. */
  sync: string;
}

/** `wtorek, 29 września`: the weekday comes from the calendar date, not from `Intl`. */
export function longDate(day: string): string {
  const weekday = dayLabel(day).split(" · ")[0]!.toLowerCase();
  return `${weekday}, ${Number(day.slice(8, 10))} ${monthGenitive(day.slice(0, 7))}`;
}

interface SyncFacts {
  /** `H:MM` of the oldest last successful sync among active connections, or `null`. */
  oldest: string | null;
  /** The same sync as an instant (ms), for the header's day (AC19); `null` with `oldest`. */
  oldestMs: number | null;
  /** Banks (active connections) that have never synced. */
  neverSynced: string[];
  activeCount: number;
  next: string;
}

function syncFacts(connections: readonly ConnectionRecord[], now: Date): SyncFacts {
  const active = connections.filter((connection) => connection.status === "active");
  const neverSynced = active
    .filter((connection) => connection.last_successful_sync_at === null)
    .map((connection) => bankLabel(connection.institution_name));
  let oldest: { text: string; ms: number; micros: bigint } | null = null;
  for (const connection of active) {
    if (connection.last_successful_sync_at === null) continue;
    const micros = instantMicros(connection.last_successful_sync_at);
    if (oldest === null || micros < oldest.micros) {
      oldest = {
        text: warsawTime(new Date(connection.last_successful_sync_at)),
        ms: new Date(connection.last_successful_sync_at).getTime(),
        micros,
      };
    }
  }
  return {
    oldest: oldest?.text ?? null,
    oldestMs: oldest?.ms ?? null,
    neverSynced,
    activeCount: active.length,
    next: warsawTime(nextSyncAfter(now)),
  };
}

export function buildHeader(home: HomeData): HeaderView {
  const facts = syncFacts(home.connections, home.now);
  let sync: string;
  if (facts.neverSynced.length > 0) {
    // The stalest source is the honest one (R13): a bank that never synced outranks any time.
    sync = `${facts.neverSynced.map((bank) => `${bank}: jeszcze nie zsynchronizowano`).join(" · ")} · następna ${facts.next}`;
  } else if (facts.oldestMs !== null) {
    // The day joins the time (§4.8, AC19): `7:05` today, `wczoraj 20:00`, `28.09 13:00`.
    sync = `Zsynchronizowano ${headerSyncTime(facts.oldestMs, home.now)} · następna ${facts.next}`;
  } else {
    sync = `Brak aktywnych połączeń · następna ${facts.next}`;
  }
  return { date: longDate(home.today), sync };
}

// ---------------------------------------------------------------------------
// Balance carousel (spec §4.1, §6.4, AC11, AC12)
// ---------------------------------------------------------------------------

export interface BalanceLineView {
  id: string;
  label: string;
  colour: AccountColour;
  /** The amount, or `—` when the bank returned no balance of the needed kind. */
  amount: string;
  /** The quiet dot after the name: a manual item in this row is stale (AC15). */
  stale: boolean;
  /** „stan z 12.10” after the name of an account of an expired connection (#190), „stan z wczoraj 20:00” after
   * the name of a row whose balance did not arrive in the newest run that worked on its bank (§4.7); else `null`. */
  note: string | null;
  /** The figure is a last known balance, not a fresh one: drawn in the muted ink (#190, §4.7). */
  muted: boolean;
}

export interface BalanceCardView {
  key: "konta" | "oszczednosci" | "zobowiazania";
  title: string;
  subtitle: string | null;
  /** One formatted sum per currency (`—` when no line has a figure); empty for an empty card. */
  sums: string[];
  lines: BalanceLineView[];
  /** What an empty card says; `null` when it has lines. */
  empty: string | null;
}

/** `30.09`: the day without a leading zero, the month with one (AC14). */
export function manualDayLabel(day: string): string {
  return `${Number(day.slice(8, 10))}.${day.slice(5, 7)}`;
}

/** `1 234,56 zł`, `−12,00 zł`. A balance is signed (an overdrawn account), unlike a transaction. */
export function formatBalance(minor: number, currency: string): string {
  return `${minor < 0 ? MINUS_SIGN : ""}${formatMagnitude(minor)}${CURRENCY_SEPARATOR}${currencySymbol(currency)}`;
}

function balanceOf(account: AccountRecordWithBalances, type: BalanceRecord["balance_type"]) {
  return account.balances.find((balance) => balance.balance_type === type) ?? null;
}

/**
 * An `expired` connection that no longer stands for its bank (#190): the bank has an `active` connection (a
 * renewal), or a newer `expired` one (renewed more than once). "Same bank" is `institution_name`, as in
 * `newestConnectionPerInstitution` (`_shared/health/freshness.ts`, job 3 AC14); "newer" is `created_at`.
 */
function isRenewed(expired: ConnectionRecord, connections: readonly ConnectionRecord[]): boolean {
  return connections.some((other) => {
    if (other === expired || other.institution_name !== expired.institution_name) return false;
    if (other.status === "active") return true;
    // /cto: a bank renewed several times leaves several expired connections; only the newest of them stands for
    // the bank, or each older one would add its own line and its own stale balance to the total.
    return other.status === "expired" && other.created_at !== undefined && expired.created_at !== undefined
      && other.created_at > expired.created_at;
  });
}

/**
 * The date of an account's last known balance: of the balances its figure is made of, the oldest one's
 * `balances.reference_date` (the bank's own, a `date`), else the Warsaw date of `balances.fetched_at` (when the
 * sync last stored it) — Lazur sends no `reference_date` (decision 2026-09-20), Orbita always does.
 */
function balanceDay(account: AccountRecordWithBalances, types: readonly BalanceRecord["balance_type"][]): string | null {
  const days = types.flatMap((type) => {
    const balance = balanceOf(account, type);
    if (balance === null) return [];
    if (balance.reference_date != null) return [balance.reference_date];
    return balance.fetched_at == null ? [] : [warsawDate(new Date(balance.fetched_at))];
  });
  return days.length === 0 ? null : days.reduce((a, b) => (b < a ? b : a));
}

/** What a bank's accounts on one card become: one row (spec §4.3). */
const SOSNA_BANK = "Sosna Bank";

/** The most rows a card names before the rest sum into „Pozostałe (n)" (AC17). */
const NAMED_ROWS = 3;

interface Source {
  id: string;
  /** The currency of the account (`PLN` for a manual item and an uploaded account). */
  currency: string;
  /** The bank the account belongs to; `null` for a manual item, which is its own row. */
  bank: string | null;
  /** The account's own label, or the manual item's name. */
  label: string;
  colour: AccountColour;
  /** `null` is a missing balance. */
  value: { minor: number; currency: string } | null;
  stale: boolean;
  /** An account of an `expired` connection (#190): the Warsaw date (`YYYY-MM-DD`) of its balance, `null`
   * when it has no figure or no date; `null` itself for an account of an `active` connection. */
  expired: { asOf: string | null } | null;
  /** The account's balance did not arrive in the newest run that worked on its bank (§4.7); `null` when it did, and
   * always `null` for an expired connection, whose rows keep #190's note. */
  gap: BalanceGap | null;
}

/** A balance that did not arrive: the start of the newest run that brought it, and the note that says so. Both `null`
 * when no run in the ones read ever brought it. */
interface BalanceGap {
  whenMs: number | null;
  note: string | null;
}

/**
 * The gap of a row made of several: the oldest one's (§4.7). A part that never arrived has no moment to
 * name, and it is older than any that has one, so the row carries no note then (as the banner's title drops
 * its „od {when}”).
 */
function oldestGap(gaps: readonly (BalanceGap | null)[]): BalanceGap | null {
  const present = gaps.filter((gap): gap is BalanceGap => gap !== null);
  if (present.length === 0) return null;
  if (present.some((gap) => gap.whenMs === null)) return { whenMs: null, note: null };
  return present.reduce((oldest, gap) => (gap.whenMs! < oldest.whenMs! ? gap : oldest));
}

interface Row {
  id: string;
  label: string;
  colour: AccountColour;
  value: { minor: number; currency: string } | null;
  stale: boolean;
  note: string | null;
  muted: boolean;
  /** Carried to „Pozostałe (n)”, which shows the oldest of its rows' gaps. */
  gap: BalanceGap | null;
}

/** „stan z 12.10” — the date of the figure (/pm-cpo, 2026-10-30: „wygasła · 12.10” would read as the expiry date;
 * why it is stale is the health line's and the banner's to say). Without a date (no balance ever stored) „zgoda wygasła”. */
function expiredNote(asOf: string | null): string {
  return asOf === null ? "zgoda wygasła" : `stan z ${manualDayLabel(asOf)}`;
}

/**
 * A card's sources as its rows. Accounts of ONE bank (and one currency) sum into one row: the
 * account's own label when the bank has one account on the card, the bank's name when it has two or
 * more. A manual item is its own row; one without a balance is no row (AC14).
 */
function rowsOf(sources: readonly Source[]): Row[] {
  const rows: Row[] = [];
  const banks = new Map<string, Source[]>();
  for (const source of sources) {
    if (source.bank === null) {
      if (source.value !== null) {
        rows.push({
          id: `manual:${source.id}`,
          label: source.label,
          colour: source.colour,
          value: source.value,
          stale: source.stale,
          note: null,
          muted: false,
          gap: null,
        });
      }
      continue;
    }
    // An expired bank's accounts never sum with an active connection's of the same bank.
    const key = `${source.bank}|${source.currency}${source.expired === null ? "" : "|expired"}`;
    banks.set(key, [...(banks.get(key) ?? []), source]);
  }
  for (const [key, group] of banks) {
    const figures = group.filter((source) => source.value !== null);
    const total =
      figures.length === 0
        ? null
        : { minor: figures.reduce((sum, source) => sum + source.value!.minor, 0), currency: figures[0]!.value!.currency };
    // A row of an active connection whose balance did not arrive (§4.7) is muted like an expired bank's, with
    // its own note; an expired connection's rows never carry one (`gap` is null there).
    const gap = oldestGap(group.map((source) => source.gap));
    rows.push({
      id: group.length === 1 ? group[0]!.id : `bank:${key}`,
      label: group.length === 1 ? group[0]!.label : bankLabel(group[0]!.bank!),
      colour: group[0]!.colour,
      value: total,
      stale: false,
      // The oldest balance date of the group: the figure is no fresher than its oldest part.
      note: group[0]!.expired === null ? (gap?.note ?? null) : expiredNote(oldestDay(group)),
      muted: group[0]!.expired !== null || gap !== null,
      gap,
    });
  }
  return rows;
}

function oldestDay(group: readonly Source[]): string | null {
  const days = group.flatMap((source) => (source.expired?.asOf == null ? [] : [source.expired.asOf]));
  return days.length === 0 ? null : days.reduce((a, b) => (b < a ? b : a));
}

/** Largest first; a row without a figure (`—`) after every row with one, negative ones included. */
const byAmountThenName = (a: Row, b: Row) => {
  if (a.value === null || b.value === null) {
    if (a.value !== b.value) return a.value === null ? 1 : -1;
  } else if (a.value.minor !== b.value.minor) {
    return b.value.minor - a.value.minor;
  }
  return compareNames(a.label, b.label) || a.id.localeCompare(b.id);
};

/**
 * The lines of a card (AC17): rows by amount, largest first. With four or more PLN rows the largest
 * three show by name and the rest sum into „Pozostałe (n)", n the number of rows summed; the dot
 * follows when any of them is stale. A row in another currency stays its own row by name, outside
 * that rule: nothing but PLN exists on Home today (N10), so the rule is not defined across currencies.
 */
function linesOf(rows: readonly Row[]): Row[] {
  const pln = rows.filter((row) => row.value === null || row.value.currency === "PLN").sort(byAmountThenName);
  const other = rows.filter((row) => row.value !== null && row.value.currency !== "PLN").sort(byAmountThenName);
  if (pln.length < NAMED_ROWS + 1) return [...pln, ...other];
  const rest = pln.slice(NAMED_ROWS);
  const summed = rest.filter((row) => row.value !== null);
  const restGap = oldestGap(rest.map((row) => row.gap));
  return [
    ...pln.slice(0, NAMED_ROWS),
    {
      id: "rest",
      label: `Pozostałe (${rest.length})`,
      colour: "unknown",
      value: summed.length === 0 ? null : { minor: summed.reduce((sum, row) => sum + row.value!.minor, 0), currency: "PLN" },
      stale: rest.some((row) => row.stale),
      note: restGap?.note ?? null,
      muted: restGap !== null,
      gap: restGap,
    },
    ...other,
  ];
}

function cardView(
  base: Pick<BalanceCardView, "key" | "title" | "subtitle">,
  sources: readonly Source[],
  emptyText: string,
): BalanceCardView {
  if (sources.length === 0) return { ...base, sums: [], lines: [], empty: emptyText };
  const rows = rowsOf(sources);
  const totals = new Map<string, number>();
  for (const row of rows) {
    if (row.value === null) continue;
    totals.set(row.value.currency, (totals.get(row.value.currency) ?? 0) + row.value.minor);
  }
  const currencies = [...totals.keys()].sort((a, b) =>
    a === "PLN" ? -1 : b === "PLN" ? 1 : a.localeCompare(b),
  );
  return {
    ...base,
    sums: currencies.length === 0 ? [UNAVAILABLE] : currencies.map((c) => formatBalance(totals.get(c)!, c)),
    lines: linesOf(rows).map((row) => ({
      id: row.id,
      label: row.label,
      colour: row.colour,
      amount: row.value === null ? UNAVAILABLE : formatBalance(row.value.minor, row.value.currency),
      stale: row.stale,
      note: row.note,
      muted: row.muted,
    })),
    empty: null,
  };
}

/** `storedDay` is the Warsaw date of the stored figure (`balanceDay`), `null` when there is none. A balance whose last
 * arrival is older than the runs read reads as #190 does, „stan z {d.mm}” of its figure; with no stored figure the row
 * shows „—” and no note (/pm-cpo 2026-11-06, spec §4.7). */
function gapOf(note: BalanceNote | undefined, hasFigure: boolean, storedDay: string | null): BalanceGap | null {
  if (note === undefined) return null;
  // No stored figure: „—” and no note, whenever its balance last arrived (an empty balance list arrives too).
  if (!hasFigure) return { whenMs: note.whenMs, note: null };
  if (note.whenMs !== null || storedDay === null) return { whenMs: note.whenMs, note: note.note };
  return { whenMs: Date.parse(`${storedDay}T00:00:00Z`), note: expiredNote(storedDay) };
}

/**
 * A manual item as a source (spec §4.3). Its current balance is its newest entry (`entries[0]`, read
 * ordered by "Stan na", AC12). Stale by `isManualStale` (AC15). Amounts are unsigned, so a
 * Zobowiązania item is a positive figure like card debt (AC16).
 */
function manualSource(record: ManualItemRecord, now: Date): Source {
  const current = record.entries[0] ?? null;
  return {
    id: record.id,
    currency: "PLN",
    bank: null,
    label: record.name,
    colour: "manual",
    value: current === null ? null : { minor: current.amount_minor, currency: "PLN" },
    stale: isManualStale(current?.as_of ?? null, now),
    expired: null,
    gap: null,
  };
}

/**
 * The three cards, always, in this order. Accounts of an `active` connection count, and so do those of an
 * `expired` one (#190): its last known balance stays on the card, muted, with „stan z d.mm”, and is
 * summed like any other. `rejected` connections stay out. A consent renewal leaves the
 * old connection `expired` with its own account rows and last balances: while the same bank (same
 * `institution_name`, the rule of `newestConnectionPerInstitution`) has a newer `active` connection,
 * the expired one's accounts are neither shown nor summed. A current account is `accounts.kind = 'current'`, a card is `'card'` (the
 * sync sets it from the shape of the balances, sync spec AC34).
 *
 * Konta: `ITAV` only, Lazur's "dostępne" (spec §6.4, S6; `docs/bank-behaviour.md`): an account without
 * it has no figure and is left out of the sum. Zobowiązania: `ITBD − ITAV` (R05, the
 * limit minus what is available); a card missing either has no figure.
 *
 * `balanceNotes` (account id → note, from `evaluateBankSync`) marks the accounts of an active connection whose balance
 * did not arrive in the newest run that worked on their bank (§4.7): the row showing it — its own, a summed one or
 * „Pozostałe (n)” — carries `stan z {when}` and a muted figure; the figure still counts in the sum.
 *
 * Uploaded Sosna accounts (`uploaded`, no connection) join Oszczędności i inwestycje as one bank,
 * "Sosna Bank" (sosna spec §4.4, AC15). Every figure on Home is PLN today: an uploaded account has
 * no currency in its read and is taken as PLN.
 *
 * Rows are one line each (manual-balances spec §4.3): see `rowsOf` and `linesOf`. A card with no
 * account and no manual item shows its empty-state text (AC18); a card with sources none of which
 * has a balance shows `—` and no rows.
 */
export function buildBalanceCards(
  connections: readonly ConnectionRecord[],
  accounts: readonly AccountRecordWithBalances[],
  manual: readonly ManualItemRecord[] = [],
  now: Date = new Date(),
  uploaded: readonly UploadedAccountView[] = [],
  balanceNotes: ReadonlyMap<string, BalanceNote> = new Map(),
): BalanceCardView[] {
  const shown = new Map(
    connections
      .filter((c) => c.status === "active" || (c.status === "expired" && !isRenewed(c, connections)))
      .map((c) => [c.id, c]),
  );
  const sources = (
    kind: "current" | "card",
    value: (a: AccountRecordWithBalances) => Source["value"],
    types: readonly BalanceRecord["balance_type"][],
  ) =>
    accounts
      .filter((account) => account.kind === kind && account.connection_id !== null && shown.has(account.connection_id))
      .map((account): Source => {
        const connection = shown.get(account.connection_id!)!;
        const bank = connection.institution_name;
        const figure = value(account);
        return {
          id: account.id,
          // The currency of the figure: a balance's own currency is the one that is summed.
          currency: figure?.currency ?? account.currency,
          bank,
          label: accountLabel(bank, account.kind),
          colour: accountColour(bank, account.kind),
          value: figure,
          stale: false,
          expired: connection.status === "expired" ? { asOf: figure === null ? null : balanceDay(account, types) } : null,
          gap: connection.status === "active" ? gapOf(balanceNotes.get(account.id), figure !== null, figure === null ? null : balanceDay(account, types)) : null,
        };
      })
      .sort((a, b) => compareNames(a.label, b.label) || a.id.localeCompare(b.id));

  const current = sources("current", (account) => {
    const balance = balanceOf(account, "ITAV");
    return balance === null ? null : { minor: balance.amount_minor, currency: balance.currency };
  }, ["ITAV"]);
  const cards = sources("card", (account) => {
    const limit = balanceOf(account, "ITBD");
    const available = balanceOf(account, "ITAV");
    if (limit === null || available === null || limit.currency !== available.currency) return null;
    return { minor: limit.amount_minor - available.amount_minor, currency: limit.currency };
  }, ["ITBD", "ITAV"]);
  const sosna = uploaded.map((account): Source => ({
    id: account.accountId,
    currency: "PLN",
    bank: SOSNA_BANK,
    label: account.name,
    colour: "sosna",
    value: { minor: account.balanceMinor, currency: "PLN" },
    stale: false,
    expired: null,
    gap: null,
  }));
  const manualOf = (group: ManualGroup) =>
    manual.filter((record) => record.item_group === group).map((record) => manualSource(record, now));

  return [
    cardView(
      { key: "konta", title: "Konta", subtitle: "dostępne od ręki" },
      [...current, ...manualOf("konta")],
      "Brak podłączonych kont",
    ),
    cardView(
      { key: "oszczednosci", title: "Oszczędności i inwestycje", subtitle: null },
      [...sosna, ...manualOf("oszczednosci")],
      "Brak pozycji",
    ),
    cardView(
      { key: "zobowiazania", title: "Zobowiązania", subtitle: null },
      [...cards, ...manualOf("zobowiazania")],
      "Brak kart kredytowych",
    ),
  ];
}

// ---------------------------------------------------------------------------
// Lists (spec §4.1, AC7, AC8, AC13)
// ---------------------------------------------------------------------------

export interface DaySectionView {
  date: string;
  /** `Dziś · wtorek 29 wrz`, `Wczoraj · …`, or a plain day header for an earlier day. */
  label: string;
  net: DayNetView | null;
  rows: RowView[];
  /** What an empty day says (AC13); `null` when it has rows. */
  empty: string | null;
}

export interface HomeListsView {
  today: DaySectionView;
  yesterday: DaySectionView;
  /**
   * The five days of the recent window before yesterday, newest first, each with every row it holds
   * and its day net (smooth-small-fixes spec §4.5, AC18). A day with no rows is omitted.
   */
  week: DaySectionView[];
  /** Days before the window that hold rows new to this member, newest first (AC19). */
  earlier: DaySectionView[];
  /** N of "Pokaż N nowe z wcześniejszych dni". */
  earlierCount: number;
  /** The whole button text; `null` when N = 0. */
  earlierButton: string | null;
}

const NEW_FORMS = { one: "nową", few: "nowe", many: "nowych" } as const;

/** `Pokaż 1 nową`, `Pokaż 3 nowe`, `Pokaż 5 nowych`: see `earlierButtonText`. */
export function earlierButtonText(count: number): string {
  return `Pokaż ${count} ${polishPlural(count, NEW_FORMS)} z wcześniejszych dni`;
}

// A day in an earlier year than today carries its year (audit F31): in January the window and the
// new rows of earlier days can reach back into December. A day of this year reads as it always did.
function yearSuffix(day: string, today: string): string {
  return day.slice(0, 4) < today.slice(0, 4) ? ` ${day.slice(0, 4)}` : "";
}

function shortDay(day: string, today: string): string {
  // `WTOREK · 29 WRZ` as the frame's `WTOREK 29 WRZ`, in the case the text is written in.
  const [weekday, date] = dayLabel(day).split(" · ");
  return `${weekday!.toLowerCase()} ${date!.toLowerCase()}${yearSuffix(day, today)}`;
}

export function buildLists(home: HomeData): HomeListsView {
  const facts = syncFacts(home.connections, home.now);
  const lastSync = facts.oldest === null ? "jeszcze nie zsynchronizowano" : `ostatnia synchronizacja ${facts.oldest}`;
  const emptyToday = `Brak transakcji · ${lastSync}, następna ${facts.next}`;

  // Yesterday is over, so the sync times say nothing there (owner, 2026-10-19).
  const section = (prefix: string, date: string, emptyDay: string): DaySectionView => {
    const listed = home.recent.filter((row) => row.resolvedDate === date);
    return {
      date,
      label: `${prefix} · ${shortDay(date, home.today)}`,
      net: listed.length === 0 ? null : dayNetOf(listed),
      rows: buildRows(home.data, listed),
      empty: listed.length === 0 ? emptyDay : null,
    };
  };

  // The rest of the window: `recent` holds every row of each of its days, so a day's net is right.
  // Grouped by date and ordered newest first; a date with no row is no section (AC18).
  const weekDates = [...new Set(home.recent.map((row) => row.resolvedDate))]
    .filter((date) => date !== home.today && date !== home.yesterday)
    .sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));
  const week = weekDates.map((date): DaySectionView => {
    const listed = home.recent.filter((row) => row.resolvedDate === date);
    return { date, label: `${dayLabel(date)}${yearSuffix(date, home.today)}`, net: dayNetOf(listed), rows: buildRows(home.data, listed), empty: null };
  });

  const earlier: DaySectionView[] = [];
  const earlierViews = buildRows(home.data, home.earlierNew);
  for (const [index, row] of home.earlierNew.entries()) {
    let day = earlier[earlier.length - 1];
    if (day === undefined || day.date !== row.resolvedDate) {
      // No net on an earlier day: only its new rows are loaded, and a net of part of a day would be
      // a wrong figure under a day header.
      day = { date: row.resolvedDate, label: `${dayLabel(row.resolvedDate)}${yearSuffix(row.resolvedDate, home.today)}`, net: null, rows: [], empty: null };
      earlier.push(day);
    }
    day.rows.push(earlierViews[index]!);
  }

  const earlierCount = home.earlierNew.length;
  return {
    today: section("Dziś", home.today, emptyToday),
    yesterday: section("Wczoraj", home.yesterday, "Brak transakcji"),
    week,
    earlier,
    earlierCount,
    earlierButton: earlierCount === 0 ? null : earlierButtonText(earlierCount),
  };
}
