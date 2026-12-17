/**
 * Who gets which push notification: the pure decisions of #149 (from the sync) and #150 (the
 * scheduled checks), .ai/specs/2026-10-24-push-notifications.md §4.2, §5 AC9–AC18, §6's
 * occurrence keys. Sending, the database and the "once" guard are other tasks: this file only says,
 * for plain data in, which `{ userId, kind, occurrenceKey, payload }` should exist.
 *
 * "Once per occurrence" (§4.2) is not decided here. Every function returns the notifications the
 * current state calls for, every time it is asked; `notification_sent`'s unique (member, kind, key)
 * (§6, P1) is what turns that into "once", so a key here holds §6's ingredients and nothing else.
 * Which check calls which function — (a) daily and (f) only at the one after 20:00 (§4.2) — is the
 * caller's too: nothing here reads a clock or knows which run it is in.
 *
 * Reused, not restated (§9): `evaluateHealth` (job 3's freshness and consent levels),
 * `monthChecklist`/`monthKind` (the closing checklist Miesiąc draws), `isOutsideTotals`
 * (`month/net.ts`), `sameNumber` (`pairs/number.ts`), `HoldMatch` (the hold carry's own pairing
 * shape, `holds/match.ts`), `formatTransactionAmount` (the list's amounts, `money.ts`), and job 3's
 * Polish phrases (`health/labels.ts`).
 *
 * Readings where the spec is silent are named in the function they shape, each as a constant or a
 * single line to change.
 *
 * Reconciled by #150 P4 (.ai/review/push-p4-impl.md): every payload is built by P1's `payload.ts`
 * (`notificationPayload`, which also sets the payload's `kind`), and the cloud task's duplicate
 * builder `envelope.ts` is gone; members arrive with their effective settings already resolved by
 * the database (`settings.ts`, `memberFromEffectiveRow`), so AC8's defaults are not restated here.
 * `decideScheduledChecks` is the one place that says which kinds a scheduled check sends.
 *
 * #149 P3 (.ai/review/push-p3-impl.md): the sync calls `decideNewRowsPerSync` and `decideLargeSpend`
 * through `fromSync.ts`. (e) now compares the amount that counts in totals (`countingAmountMinor`,
 * #145's part-by-part rule for a split row) and leaves out a hold the same run's carry took over.
 * Round 2: both per-sync kinds count only rows dated in the last `SYNC_NOTIFY_RECENT_DAYS` days, and
 * every (a) body's „bez kategorii” number is `isUncategorised`'s, the rule its tap target lists by.
 * Round 3: (e) judges every row the run upserted, not only those it inserted (AC15 "first reaches").
 * AC17c (.ai/review/push-p3-since-impl.md): (e) only for purchases that arrived after the member's (e)
 * became active (`arrivedWhileActive`).
 *
 * Dependency-free with no I/O and no clock (AGENTS.md, "Domain logic goes in
 * supabase/functions/_shared/"): `now` is an input, read in Europe/Warsaw through `calendar.ts`.
 */

import { currentMonthKey, shiftMonth, warsawDate } from "../calendar.ts";
import type { ConsentLevel } from "../health/consentLevel.ts";
import { evaluateHealth, type ConnectionRecord, type RunRecord } from "../health/freshness.ts";
import {
  BACKUP_AMBER_AFTER_DAYS,
  backupAgeDays,
  consentBannerText,
  dayCount,
  expiresPhrase,
  HOURS_BEFORE_DAYS,
} from "../health/labels.ts";
import { bankLabel } from "../health/bankLabels.ts";
import { bankSyncContexts, type SyncReadingRows } from "../health/syncReadings.ts";
import { MS_PER_HOUR, toMillis, type Timestamp } from "../health/time.ts";
import type { HoldMatch } from "../holds/match.ts";
import {
  monthChecklist,
  monthKind,
  type ChecklistConnection,
  type ChecklistManualItem,
  type ChecklistUploadedAccount,
} from "../month/checklist.ts";
import { clockTime, monthNominative } from "../month/labels.ts";
import { isOutsideTotals } from "../month/net.ts";
import { isUncategorised, type SplitPart } from "../transactions/filter.ts";
import { splitParts } from "../transactions/split.ts";
import { formatTransactionAmount, type Direction } from "../money.ts";
import { sameNumber } from "../pairs/number.ts";
import { polishPlural, type PolishForms } from "../plural.ts";
import { timestampMicros, timestampMicrosOrNull } from "./instant.ts";
import { notificationPayload, type NotificationPayload } from "./payload.ts";
import {
  isKindOn,
  type Member,
  type NewRowsMode,
  type NotificationKind,
  type NotificationSettings,
} from "./settings.ts";

/** One notification for one member: what `notification_sent` keys on, and what is sent. */
export interface Notification {
  userId: string;
  kind: NotificationKind;
  /** §6's occurrence key for the kind. Never an amount or a merchant (§6). */
  occurrenceKey: string;
  payload: NotificationPayload;
}

// ---------------------------------------------------------------------------------------------
// Tap targets (§4.2 "Tap opens", AC19)
// ---------------------------------------------------------------------------------------------

/** Home: `src/app/(app)/page.tsx`. */
export const HOME_PATH = "/";

/** Połączenia: `src/app/(app)/wiecej/polaczenia/`. */
export const CONNECTIONS_PATH = "/wiecej/polaczenia";

/** Więcej: `src/app/(app)/wiecej/`. */
export const MORE_PATH = "/wiecej";

/** A transaction's details: `src/app/(app)/transakcje/[id]/`. */
export function transactionPath(transactionId: string): string {
  return `/transakcje/${encodeURIComponent(transactionId)}`;
}

/** Miesiąc on `month`: `miesiac` is the month parameter (`src/lib/selected-month.ts`). */
export function monthPath(month: string): string {
  return `/miesiac?miesiac=${month}`;
}

// ---------------------------------------------------------------------------------------------
// Shared
// ---------------------------------------------------------------------------------------------

/**
 * The members the kind goes to (AC18), each with the settings that apply to them. A member's
 * settings are their effective ones (AC8's defaults already applied by the database, `settings.ts`).
 */
function recipients(
  members: readonly Member[],
  kind: NotificationKind,
): { userId: string; settings: NotificationSettings }[] {
  return members
    .filter((member) => isKindOn(member.settings, kind))
    .map((member) => ({ userId: member.userId, settings: member.settings }));
}

/**
 * One copy of the same notification for every member who has the kind on; the payload is P1's
 * (`payload.ts`), carrying the kind.
 */
function toEveryone(
  members: readonly Member[],
  kind: NotificationKind,
  occurrenceKey: string,
  body: string,
  path: string,
  mode?: NewRowsMode,
): Notification[] {
  const people = recipients(members, kind).filter(
    ({ settings }) => mode === undefined || settings.newRowsMode === mode,
  );
  if (people.length === 0) return [];
  const payload = notificationPayload(body, path, kind);
  return people.map(({ userId }) => ({ userId, kind, occurrenceKey, payload }));
}

/**
 * An instant as a key ingredient: always the same ISO-8601 text for the same instant, whether
 * PostgREST wrote `+00:00` or `Z`, or the caller passed a `Date`. Postgres keeps microseconds and
 * a JS instant keeps milliseconds, so the key is stable only when every caller goes through here.
 */
export function instantKey(value: Timestamp, what: string): string {
  return new Date(toMillis(value, what)).toISOString();
}

// ---------------------------------------------------------------------------------------------
// (a) Nowe transakcje — AC9, AC10, AC11
// ---------------------------------------------------------------------------------------------

/** A bank row a sync run inserted (`transactions`, `origin = 'bank'`), booked or hold. */
export interface InsertedRow {
  /** `transactions.id`. */
  id: string;
  /** `transactions.direction`. */
  direction: Direction;
  /** `transactions.amount_minor`, unsigned grosze. */
  amountMinor: number;
  /** `transactions.currency`. */
  currency: string;
  /**
   * The row's display name as the list draws it (§4.2: "Merchant = the row's display name as on
   * the list"). The list's rule — `merchant_display`, else `description_raw`, else a placeholder —
   * lives in `src/lib/transakcje/view.ts` (`rowMapper`), which `_shared` cannot import; the caller
   * supplies the result.
   */
  merchant: string;
  /** `transactions.category_id`; `null` is „bez kategorii”. */
  categoryId: string | null;
}

/**
 * The rows that count as new (AC10): the inserted rows less the booked rows among them that the
 * hold carry paired to an existing hold (`HoldMatch.bookedId`, which the caller applied through
 * `pair_hold`, so a hold's `paired_with` now points at it).
 *
 * Reading: §4.2's "N = inserted − take-overs" is applied as a set difference over the inserted
 * rows. A take-over whose booked row an earlier run inserted (the carry looks back three days,
 * `holds/window.ts`) was never in this run's inserted rows, and subtracting it would count another
 * row out.
 */
export function newRowsOf<T extends Pick<InsertedRow, "id">>(
  inserted: readonly T[],
  takeOvers: readonly HoldMatch[],
): T[] {
  const takenOver = new Set(takeOvers.map((match) => match.bookedId));
  return inserted.filter((row) => !takenOver.has(row.id));
}

/** Up to this many merchants with amounts in a per-sync body (§4.2, /pm-cpo decision 6). */
export const NEW_ROWS_NAMED = 2;

/**
 * Reading: §4.2 shows only N = 3 („3 nowe”). The word agrees with N as Polish does — „1 nowa”,
 * „2 nowe”, „5 nowych” (a transaction is feminine) — through `plural.ts`, rather than „5 nowe”.
 */
const NEW_FORMS: PolishForms = { one: "nowa", few: "nowe", many: "nowych" };

/** §4.2 daily: „Dziś 7 nowych transakcji”, with the same agreement as `NEW_FORMS`. */
const NEW_TRANSACTION_FORMS: PolishForms = {
  one: "nowa transakcja",
  few: "nowe transakcje",
  many: "nowych transakcji",
};

/**
 * What the „bez kategorii” count reads of a row: `isUncategorised`'s inputs. The flags are optional
 * here only because the daily digest's rows (`DailyRow`) predate them; every reader sets them (the
 * sync's `fromSync.ts`, notify-checks' `readBankRowsInsertedSince`), and an absent flag reads as
 * `false` — the row counts.
 */
export interface UncategorisedInputs {
  categoryId: string | null;
  categoryIsOwnTransfer?: boolean;
  excludedFromTotals?: boolean;
  paired?: boolean;
}

/**
 * The „N bez kategorii” of an (a) body (#149 P3 round 2, /cto): `isUncategorised`, the rule the tap
 * filter `/transakcje?bez=1` lists by, so the number in the notification is the number of rows the
 * tap shows (known-traps 10) — a row with no category that is paired, or switched out of the
 * settlements, is not uncategorised work and is not counted.
 */
function uncategorisedCount(rows: readonly UncategorisedInputs[]): number {
  return rows.filter((row) =>
    isUncategorised({
      categoryId: row.categoryId,
      categoryIsOwnTransfer: row.categoryIsOwnTransfer === true,
      excludedFromTotals: row.excludedFromTotals === true,
      paired: row.paired === true,
    }),
  ).length;
}

function uncategorisedSuffix(count: number): string {
  return count >= 1 ? ` · ${count} bez kategorii` : "";
}

/**
 * A new-rows push opens Home, with or without uncategorised rows (owner, 2026-11-19 user test: „Home zamiast bez
 * kategorii”, #266; until then §4.2 sent it to `/transakcje?bez=1` when any row had no category). The body still
 * counts them.
 */
const NEW_ROWS_PATH = HOME_PATH;

/**
 * The per-sync body (§4.2): „3 nowe: Biedronka −86,40 zł, Orlen −250,00 zł i 1 więcej · 1 bez
 * kategorii”. The merchants named are the first `NEW_ROWS_NAMED` rows in the order given: the
 * spec does not say which two, so the caller's order decides.
 */
export function perSyncBody(rows: readonly (InsertedRow & UncategorisedInputs)[]): string {
  const count = rows.length;
  const named = rows
    .slice(0, NEW_ROWS_NAMED)
    .map(
      (row) =>
        `${row.merchant} ${formatTransactionAmount(row.direction, row.amountMinor, row.currency)}`,
    )
    .join(", ");
  const more = count > NEW_ROWS_NAMED ? ` i ${count - NEW_ROWS_NAMED} więcej` : "";
  return `${count} ${polishPlural(count, NEW_FORMS)}: ${named}${more}${uncategorisedSuffix(uncategorisedCount(rows))}`;
}

/**
 * How far back a row the sync inserted may be dated and still notify, in days (#149 P3 round 2,
 * /cto's decision). Why: a bank linked for the first time (Iskra was about to be) makes its first run
 * fetch up to two years of history (`eb/window.ts`), and every one of those rows is "inserted by the
 * run" — without a bound, (a) would read „300 nowych” and (e) would fire for every large purchase of
 * the past two years. A row is recent when its `transaction_date_resolved` is on or after the Warsaw
 * date of the run minus this many days (so with 7: the run's day and the seven days before it);
 * an older inserted row counts for nothing in (a) or (e), including the daily digest (#181).
 */
export const SYNC_NOTIFY_RECENT_DAYS = 7;

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** `day` (`YYYY-MM-DD`) shifted by `delta` calendar days. */
function shiftDay(day: string, delta: number): string {
  return new Date(Date.parse(`${day}T00:00:00.000Z`) + delta * 24 * MS_PER_HOUR).toISOString().slice(0, 10);
}

/** `SYNC_NOTIFY_RECENT_DAYS`'s rule for one row. Throws on a date that is not `YYYY-MM-DD`. */
export function isRecentForSync(transactionDateResolved: string, now: Date): boolean {
  if (!DAY_PATTERN.test(transactionDateResolved) || !Number.isFinite(Date.parse(`${transactionDateResolved}T00:00:00.000Z`))) {
    throw new Error("notify: transaction_date_resolved is not a day");
  }
  return transactionDateResolved >= shiftDay(warsawDate(now), -SYNC_NOTIFY_RECENT_DAYS);
}

/** A row the sync wrote, as (a) per sync and (e) read it: what they count, name and exclude by. */
export type SyncRow = SpendRow & {
  /** `transactions.transaction_date_resolved` (`YYYY-MM-DD`), read for `SYNC_NOTIFY_RECENT_DAYS`. */
  transactionDateResolved: string;
  /**
   * `transactions.hold_state` (round 3): `null` for a booked row. Optional only so a row built
   * without it reads as visible; the sync's reader always sets it (`fromSync.ts` `spendRowFrom`).
   */
  holdState?: "pending" | "paired" | "expired" | null;
  /**
   * AC17c: when the purchase first arrived — the row's `transactions.inserted_at`, or, for a booked row
   * that took a hold over, the hold's — a `timestamptz` as PostgREST writes it (`fromSync.ts` sets it,
   * `withPurchaseArrival`). `null` when it is not known: (e) is then sent to nobody for the row. Read by
   * `decideLargeSpend` only; (a) does not look at it.
   */
  purchaseArrivedAt: string | null;
};

/** The inserted rows recent enough to notify (`SYNC_NOTIFY_RECENT_DAYS`), in the order given. */
export function recentForSync<T extends Pick<SyncRow, "transactionDateResolved">>(rows: readonly T[], now: Date): T[] {
  return rows.filter((row) => isRecentForSync(row.transactionDateResolved, now));
}

/**
 * (a) per sync — AC9, AC10: one notification per member in `per_sync` mode with (a) on, when the
 * run's N ≥ 1. N counts only recent rows (`SYNC_NOTIFY_RECENT_DAYS`): a run that inserted 300 rows
 * from last year and 2 from this week says „2 nowe: …”. Key: the run id (§6).
 */
export function decideNewRowsPerSync(input: {
  /** `sync_runs.id` of the run. */
  runId: string;
  /** The run's instant (its frozen `now`): the recency bound is read from its Warsaw date. */
  now: Date;
  /** Every row the run inserted, booked or hold, in the order the body should name them. */
  inserted: readonly SyncRow[];
  /** The hold carry's pairings this run applied. */
  takeOvers: readonly HoldMatch[];
  members: readonly Member[];
}): Notification[] {
  const rows = newRowsOf(recentForSync(input.inserted, input.now), input.takeOvers);
  if (rows.length === 0) return [];
  return toEveryone(
    input.members,
    "new_rows",
    input.runId,
    perSyncBody(rows),
    NEW_ROWS_PATH,
    "per_sync",
  );
}

/** §4.2: the fallback digest cutoff and the start of yesterday's evening-run window. */
export const DAILY_FROM_HOUR = 20;

function previousDay(day: string): string {
  return new Date(Date.parse(`${day}T00:00:00.000Z`) - 24 * MS_PER_HOUR).toISOString().slice(0, 10);
}

/**
 * #181: query `sync_runs.started_at` in [yesterday 20:00, today's midnight), Warsaw time.
 * 20:00 UTC is 21:00 or 22:00 on that same Warsaw date, so its clock gives that evening's
 * offset. Warsaw has no clock change between 20:00 and midnight; yesterday's offset is used
 * even when today's differs. The Edge Function reads the latest start inside this range.
 */
export function previousEveningRunRange(now: Date): { since: Date; toExclusive: Date } {
  const yesterday = previousDay(warsawDate(now));
  const utcEvening = Date.parse(`${yesterday}T${DAILY_FROM_HOUR}:00:00.000Z`);
  const offsetHours = Number(clockTime(utcEvening).split(":")[0]) - DAILY_FROM_HOUR;
  const since = new Date(utcEvening - offsetHours * MS_PER_HOUR);
  return { since, toExclusive: new Date(since.getTime() + (24 - DAILY_FROM_HOUR) * MS_PER_HOUR) };
}

function instantMicros(value: Timestamp): number {
  return value instanceof Date ? toMillis(value, "instant") * 1000 : timestampMicros(value);
}

/**
 * #181: yesterday's latest evening run finished before yesterday's digest, so its inserts were
 * already covered. Start at that run's `finished_at`, not 20:00, to avoid counting them twice.
 * With no evening run or no finish, keep the 20:00 Warsaw fallback. The upper bound stays `now`.
 * Compare database instants to the microsecond so an insert just before the finish stays out.
 */
export function insertedSinceDailyCutoff(
  insertedAt: Timestamp,
  now: Date,
  previousEveningFinishedAt: Timestamp | null = null,
): boolean {
  const cutoff = previousEveningFinishedAt ?? previousEveningRunRange(now).since;
  const inserted = instantMicros(insertedAt);
  return inserted >= instantMicros(cutoff) && inserted <= instantMicros(now);
}

/** The daily body (§4.2): „Dziś 7 nowych transakcji · 2 bez kategorii”. */
export function dailyBody(rows: readonly UncategorisedInputs[]): string {
  const count = rows.length;
  return `Dziś ${count} ${polishPlural(count, NEW_TRANSACTION_FORMS)}${uncategorisedSuffix(uncategorisedCount(rows))}`;
}

/**
 * A bank row as the daily digest reads it: only what it counts and names. The digest's body names
 * no merchant (§4.2: „Dziś 7 nowych transakcji · 2 bez kategorii”), so none is asked for.
 */
export type DailyRow = Pick<InsertedRow, "id" | "categoryId"> &
  Omit<UncategorisedInputs, "categoryId"> & {
    /** `transactions.inserted_at`. */
    insertedAt: Timestamp;
    /** `transactions.transaction_date_resolved`, for AC17a's seven-day bound. */
    transactionDateResolved: string;
  };

/**
 * (a) daily — AC11: members in `daily` mode with (a) on get one notification for the rows inserted
 * since yesterday's evening run finished (20:00 Warsaw if absent or unfinished), counted as
 * AC10 counts them and bounded to recent resolved dates by AC17a; none when there are none.
 * Key: the Warsaw date of `now` (§6).
 */
export function decideNewRowsDaily(input: {
  now: Date;
  /** `finished_at` of the latest run started yesterday at or after 20:00 Warsaw (#181). */
  previousEveningFinishedAt?: Timestamp | null;
  /**
   * Bank rows (`origin = 'bank'`, booked or hold, whatever their state now) with their
   * `inserted_at`; rows outside the window are dropped here, so the caller may pass a wider read.
   */
  rows: readonly DailyRow[];
  /** Hold pairings whose booked row is among `rows` (any others change nothing). */
  takeOvers: readonly HoldMatch[];
  members: readonly Member[];
}): Notification[] {
  const inWindow = recentForSync(input.rows, input.now).filter((row) =>
    insertedSinceDailyCutoff(row.insertedAt, input.now, input.previousEveningFinishedAt),
  );
  const rows = newRowsOf(inWindow, input.takeOvers);
  if (rows.length === 0) return [];
  return toEveryone(
    input.members,
    "new_rows",
    warsawDate(input.now),
    dailyBody(rows),
    NEW_ROWS_PATH,
    "daily",
  );
}

// ---------------------------------------------------------------------------------------------
// (e) Duży wydatek — AC15, AC15a, AC16
// ---------------------------------------------------------------------------------------------

/** An inserted row with what AC16's exclusions read. */
export interface SpendRow extends InsertedRow {
  /** `categories.is_own_transfer` of the row's category; `false` with none (`month/net.ts`). */
  categoryIsOwnTransfer: boolean;
  /** `transactions.excluded_from_totals`. */
  excludedFromTotals: boolean;
  /** The row has a `transaction_pair_members` row (`month/net.ts`, `NetRow.paired`). */
  paired?: boolean;
  /**
   * The row's category has `categories.counts_in_totals = false` (#145); `false` with none. For a
   * split row this is the remainder's flag; each extra part carries its own (`extraParts`).
   */
  categoryOutsideTotals: boolean;
  /** `transactions.counterparty_number`; `null` when the bank sent none. */
  counterpartyNumber: string | null;
  /**
   * The row's extra parts (`transaction_split_parts`), each with its own category's flag, as the
   * list's loaders carry them (`ListRow.extraParts`). Absent or empty for a plain row. A row the sync
   * has just inserted has none of its own; it gets them only when the hold carry moves a member's
   * split from the hold onto it (`pair_hold`, the split's carry).
   */
  extraParts?: readonly SplitPart[];
}

/**
 * The currency (e)'s threshold is in. Reading: the threshold is set in zł (§4.1) and §4.2 says
 * "all amounts in PLN"; the spec names no conversion, so a row in another currency is never
 * compared with it and never sends (e). The one line to change if the owner decides otherwise.
 */
export const LARGE_SPEND_CURRENCY = "PLN";

/**
 * How much of a row's amount counts in totals, in grosze — the amount (e)'s threshold is compared
 * with. #145's rule as every figure applies it (rounds 2 and 3: `split.ts` `expandSplit`):
 *   - nothing when the whole row is outside totals: an own-transfer category, „Ignoruj w
 *     rozliczeniach”, or one side of an own-transfer pair (`isOutsideTotals`; a split never changes
 *     these, split AC21);
 *   - a plain row: its amount, or nothing when its category counts in no total;
 *   - a split row: the sum of the parts that count, each judged by its own category's flag — the
 *     remainder by the row's `categoryOutsideTotals`, an extra part by its own — so a „Wypłata
 *     gotówki” part never pushes a purchase over the threshold and a food part of the same
 *     transaction still can. `splitParts` refuses a split the database could not hold.
 *
 * Reading (P3): the spec says (e) fires when a row "reaches the member's threshold" and leaves out
 * rows in a category outside totals (AC16); for a split row it names no amount. The amount that
 * counts is the one every other figure uses for it, so that is the one compared.
 */
export function countingAmountMinor(row: SpendRow): number {
  if (
    isOutsideTotals({
      categoryIsOwnTransfer: row.categoryIsOwnTransfer,
      excludedFromTotals: row.excludedFromTotals,
      paired: row.paired,
    })
  ) {
    return 0;
  }
  const extras = row.extraParts ?? [];
  if (extras.length === 0) return row.categoryOutsideTotals ? 0 : row.amountMinor;
  const extraOutside = new Map(extras.map((part) => [part.categoryId, part.categoryOutsideTotals === true]));
  let counting = 0;
  for (const part of splitParts(row)) {
    const outside =
      part.categoryId === row.categoryId ? row.categoryOutsideTotals : extraOutside.get(part.categoryId) === true;
    if (!outside) counting += part.amountMinor;
  }
  return counting;
}

/**
 * AC16: a row that never sends (e), whatever its amount — nothing of it counts in totals
 * (`countingAmountMinor`: `isOutsideTotals`, or a category outside totals, part by part for a split
 * row), or it carries a household account's number as its counterparty.
 */
export function isLargeSpendExcluded(
  row: SpendRow,
  householdAccountNumbers: readonly string[],
): boolean {
  if (countingAmountMinor(row) === 0) return true;
  return householdAccountNumbers.some((number) => sameNumber(row.counterpartyNumber, number));
}

/**
 * §6's purchase key: the hold's id when the booked row took over a hold, else the row's own id. A
 * hold and the booked row that takes it over are one purchase, so whichever crosses the threshold
 * first sends and the other finds the key already used (AC15a).
 */
export function purchaseKey(rowId: string, takeOvers: readonly HoldMatch[]): string {
  return takeOvers.find((match) => match.bookedId === rowId)?.holdId ?? rowId;
}

/** A hold no list shows (`hold_state` `paired` or `expired`; job 5): (e) never opens one. */
export function isHiddenHold(row: Pick<SyncRow, "holdState">): boolean {
  return row.holdState === "paired" || row.holdState === "expired";
}

/** §4.2: „Duży wydatek: −1 500,00 zł · IKEA”. */
export function largeSpendBody(row: Pick<InsertedRow, "amountMinor" | "currency" | "merchant">): string {
  return `Duży wydatek: ${formatTransactionAmount("DBIT", row.amountMinor, row.currency)} · ${row.merchant}`;
}

/**
 * (e) — AC15, AC15a, AC16: for every recent (`SYNC_NOTIFY_RECENT_DAYS`) DBIT row the run upserted —
 * inserted, or updated in place (#149 P3 round 3: AC15 is "when a DBIT row *first reaches* the
 * threshold", and a stored hold the bank re-sends with a higher amount is updated, not inserted,
 * job 5 AC2) — in PLN, whose counting amount (`countingAmountMinor`) reaches a member's own threshold
 * (≥, "reaches"), not excluded by AC16: one notification to that member, keyed by the purchase. The
 * tap opens the row itself; the body names the row's whole amount (AC15: "its amount"), as the list
 * draws it.
 *
 * "First" is the once-guard's (`notification_sent`, §6), not this function's: every run that writes
 * the row asks again with the row's amount now, and a key already sent to that member is not sent
 * again. So a hold under the threshold sends nothing and its booked row over it sends at booking
 * under the hold's id; a hold whose amount grows past a member's threshold sends to that member
 * then; a row whose amount went down asks for nothing a member was not already sent (every member it
 * still reaches, it reached before at the higher amount); a re-delivered row sends nothing new.
 *
 * Not candidates of their own:
 *   - a hold that `takeOvers` names (`HoldMatch.holdId`). Reading (P3): it is paired — by this run or
 *     an earlier one — so it is hidden (a paired hold has no details screen,
 *     `src/lib/transakcje/details.ts`) and the purchase is its booked row, which carries the same
 *     key. Without this, a hold and its booked row written by one run would both be candidates under
 *     one key, and whichever came first would win the "once" guard — possibly the hidden hold.
 *   - a hold whose `holdState` is `paired` or `expired` (round 3): hidden from every list, so its
 *     tap would open nothing. A stored expired hold the bank re-sends is updated but stays expired
 *     (job 5); nothing is sent for it.
 *
 * The caller passes every take-over the rows show, whichever run made it (`fromSync.ts`
 * `takeOversFrom`): a booked row re-delivered days after it took a hold over is upserted again, and
 * must key by the hold, as it did when it was sent (AC15a).
 *
 * AC17c (owner, 2026-10-25): per member, a row is dropped when the purchase first arrived
 * (`SyncRow.purchaseArrivedAt`: the row's `inserted_at`, or its hold's) before that member's (e)
 * became active (`Member.largeSpendSince`), or when either instant is unknown (`arrivedWhileActive`).
 * So turning (e) on, turning the global switch on, or lowering the threshold never sends for a
 * purchase already in the app — a stored hold whose amount later grows past the threshold included,
 * and a booked row that took over a hold stored before that moment.
 */
export function decideLargeSpend(input: {
  /** The run's instant (its frozen `now`): the recency bound is read from its Warsaw date. */
  now: Date;
  /**
   * Every row the run upserted — inserted or updated, booked or hold (the name predates round 3).
   * Only recent ones are candidates (`SYNC_NOTIFY_RECENT_DAYS`).
   */
  inserted: readonly SyncRow[];
  /** Every hold take-over the rows show, this run's and earlier ones'. */
  takeOvers: readonly HoldMatch[];
  /** Every household account's number (`accounts.own_number`), any form `normaliseNumber` reads. */
  householdAccountNumbers: readonly string[];
  members: readonly Member[];
}): Notification[] {
  const takenOverHolds = new Set(input.takeOvers.map((match) => match.holdId));
  const candidates = recentForSync(input.inserted, input.now).filter(
    (row) =>
      row.direction === "DBIT" &&
      row.currency === LARGE_SPEND_CURRENCY &&
      !takenOverHolds.has(row.id) &&
      !isHiddenHold(row) &&
      !isLargeSpendExcluded(row, input.householdAccountNumbers),
  );
  const people = input.members.filter((member) => isKindOn(member.settings, "large_spend"));
  const notifications: Notification[] = [];
  for (const row of candidates) {
    const counting = countingAmountMinor(row);
    const payload = notificationPayload(largeSpendBody(row), transactionPath(row.id), "large_spend");
    const occurrenceKey = purchaseKey(row.id, input.takeOvers);
    for (const { userId, settings, largeSpendSince } of people) {
      if (counting >= settings.largeSpendThresholdMinor && arrivedWhileActive(row.purchaseArrivedAt, largeSpendSince)) {
        notifications.push({ userId, kind: "large_spend", occurrenceKey, payload });
      }
    }
  }
  return notifications;
}

/**
 * AC17c: the purchase first arrived at or after the member's (e) became active (`arrived >= since`,
 * compared to the microsecond — both instants come from the same database clock). `false` when either
 * instant is missing or does not read as a timestamp: (e) is never sent on a guess.
 */
export function arrivedWhileActive(purchaseArrivedAt: string | null, largeSpendSince: string | null): boolean {
  const arrived = timestampMicrosOrNull(purchaseArrivedAt);
  const since = timestampMicrosOrNull(largeSpendSince);
  if (arrived === null || since === null) return false;
  return arrived >= since;
}

// ---------------------------------------------------------------------------------------------
// (b) Coś przestało działać — AC12, AC13
// ---------------------------------------------------------------------------------------------

/**
 * §4.2's age in a (b) body: „26 godz.”, and from 48 hours whole days („2 dni”), job 3's switch
 * (`HOURS_BEFORE_DAYS`, `dayCount`). Rounded down, as job 3's banners round.
 */
export function brokenAgeText(ageMs: number): string {
  if (!Number.isFinite(ageMs) || ageMs < 0) {
    throw new Error(`notify: an age is a non-negative number of ms, got ${ageMs}`);
  }
  const hours = Math.floor(ageMs / MS_PER_HOUR);
  return hours >= HOURS_BEFORE_DAYS ? dayCount(Math.floor(hours / 24)) : `${hours} godz.`;
}

/** A `backups` row, as far as AC13 reads it. */
export interface BackupRecord {
  /** `backups.id`. */
  id: string;
  /** `backups.ran_at`. */
  ranAt: Timestamp;
}

/**
 * (b) — AC12, AC13, from job 3's rules over the same inputs (§4.1):
 *   - a stale bank (only the connection that counts for its institution): key connection id +
 *     its `last_successful_sync_at`; none when it never synced since its renewal (`null`); none
 *     while the bank has a failure or limit banner (sync errors told apart, AC23: the failure is
 *     pushed by the sync after its run, `syncFailure.ts`);
 *   - the schedule dead: key the newest run's `started_at`;
 *   - the newest backup older than 8 calendar days (job 3's amber): key that backup's id.
 *
 * Readings: with no run at all there is no "start time of the last run" to key on (§6), and with
 * no backup at all no backup id; neither sends. Each part is its own occurrence, so a stale bank
 * and a dead schedule can both send at one check.
 */
export function decideBroken(input: {
  now: Date;
  connections: readonly ConnectionRecord[];
  runs: readonly RunRecord[];
  backups: readonly BackupRecord[];
  members: readonly Member[];
  /**
   * What the sync banners are read from (sync errors told apart, §4.9, AC23). Required, not
   * optional: a caller that left it out would silently bring back the stale push beside a failure
   * banner (docs/decisions.md, 2026-09-20).
   */
  sync: SyncReadingRows;
}): Notification[] {
  const health = evaluateHealth({ connections: input.connections, runs: input.runs, now: input.now });
  const byId = new Map(input.connections.map((connection) => [connection.id, connection]));
  const notifications: Notification[] = [];

  // AC23: while a bank has a failure or limit banner, its stale-bank push (the fallback's) is not
  // sent. `evaluateBankSync` decides which banner a bank has; a bank in the fallback has none.
  const bannered = new Set(
    bankSyncContexts({
      ...input.sync,
      now: input.now,
      connections: input.connections,
      scheduleDead: health.schedule.dead,
    })
      .filter(({ reading }) => reading.kind === "failure" || reading.kind === "limit")
      .map(({ connection }) => connection.id),
  );

  for (const bank of health.banks) {
    if (!bank.stale || bank.ageMs === null) continue;
    if (bannered.has(bank.connectionId)) continue;
    const lastSync = byId.get(bank.connectionId)?.lastSuccessfulSyncAt ?? null;
    if (lastSync === null) continue;
    const key = `${bank.connectionId}:${instantKey(lastSync, "last_successful_sync_at")}`;
    // Sync errors told apart §4.2: the fallback names the bank by `bankLabel` („Iskra”), as the banners do.
    const body = `${bankLabel(bank.institutionName)}: dane nieaktualne od ${brokenAgeText(bank.ageMs)}`;
    notifications.push(...toEveryone(input.members, "broken", key, body, CONNECTIONS_PATH));
  }

  if (health.schedule.dead && health.schedule.ageMs !== null) {
    // `ageMs` is not null, so at least one run exists.
    let newestStart: Timestamp | null = null;
    for (const run of input.runs) {
      if (newestStart === null || toMillis(run.startedAt, "started_at") > toMillis(newestStart, "started_at")) {
        newestStart = run.startedAt;
      }
    }
    if (newestStart === null) throw new Error("notify: a dead schedule with an age has a run");
    const body = `Synchronizacja nie działa od ${brokenAgeText(health.schedule.ageMs)}`;
    notifications.push(
      ...toEveryone(input.members, "broken", instantKey(newestStart, "started_at"), body, CONNECTIONS_PATH),
    );
  }

  let newestBackup: BackupRecord | null = null;
  for (const backup of input.backups) {
    if (newestBackup === null || toMillis(backup.ranAt, "ran_at") > toMillis(newestBackup.ranAt, "ran_at")) {
      newestBackup = backup;
    }
  }
  if (newestBackup !== null) {
    const days = backupAgeDays(newestBackup.ranAt, input.now);
    if (days > BACKUP_AMBER_AFTER_DAYS) {
      const body = `Kopia zapasowa: ${dayCount(days)} bez kopii`;
      notifications.push(...toEveryone(input.members, "broken", newestBackup.id, body, MORE_PATH));
    }
  }

  return notifications;
}

// ---------------------------------------------------------------------------------------------
// (c) Zbliża się termin — AC14
// ---------------------------------------------------------------------------------------------

/** `28.12`: the consent's date on the Warsaw calendar, as §4.2's example writes it. */
function dayMonth(instant: Timestamp): string {
  const day = warsawDate(new Date(toMillis(instant, "consent_valid_until")));
  return `${day.slice(8, 10)}.${day.slice(5, 7)}`;
}

/**
 * §4.2: „Zgoda Orbita wygasa za 14 dni (28.12)” for `14d` and `3d` (job 3's `expiresPhrase`, so
 * N = 0 reads „wygasa dziś”). Reading: §4.2 gives no `expired` example; job 3's own banner text for
 * that level is used („Zgoda Lazur wygasła — dane z tego banku nie spływają”).
 */
export function deadlineBody(
  bank: string,
  level: ConsentLevel,
  days: number,
  consentValidUntil: Timestamp,
): string {
  if (level === "expired") return consentBannerText(bank, "expired", days);
  return `Zgoda ${bank} ${expiresPhrase(days)} (${dayMonth(consentValidUntil)})`;
}

/**
 * (c) — AC14: a connection that counts for its institution at consent level `14d`, `3d` or
 * `expired` (job 3 §4.1). Key: connection id + level (§6).
 */
export function decideDeadline(input: {
  now: Date;
  connections: readonly ConnectionRecord[];
  members: readonly Member[];
}): Notification[] {
  const health = evaluateHealth({ connections: input.connections, runs: [], now: input.now });
  const byId = new Map(input.connections.map((connection) => [connection.id, connection]));
  const notifications: Notification[] = [];
  for (const bank of health.banks) {
    if (bank.consentLevel === null) continue;
    const connection = byId.get(bank.connectionId);
    if (connection === undefined) throw new Error(`notify: no connection ${bank.connectionId}`);
    const body = deadlineBody(
      bank.institutionName,
      bank.consentLevel,
      bank.consentDays,
      connection.consentValidUntil,
    );
    const key = `${bank.connectionId}:${bank.consentLevel}`;
    notifications.push(...toEveryone(input.members, "deadline", key, body, CONNECTIONS_PATH));
  }
  return notifications;
}

// ---------------------------------------------------------------------------------------------
// (f) Miesiąc gotowy — AC17
// ---------------------------------------------------------------------------------------------

/** §4.2: „Październik gotowy do zamknięcia”. */
export function monthReadyBody(month: string): string {
  const name = monthNominative(month);
  return `${name.charAt(0).toUpperCase()}${name.slice(1)} gotowy do zamknięcia`;
}

/** The month (f) is about at `now`: the Warsaw month before `now`'s, `YYYY-MM`. */
export function previousMonthOf(now: Date): string {
  return shiftMonth(currentMonthKey(now), -1);
}

/**
 * The previous month's closing checklist inputs, read as Miesiąc reads them (#150 P4 round 2): every
 * input of `monthChecklist` except the month, plus whether the month is closed.
 */
export interface MonthReadyInputs {
  connections: readonly ChecklistConnection[];
  /** The month's listed rows with no category (`countUncategorisedRows`). */
  uncategorisedCount: number;
  /** The month's listed rows that are card holds still pending. */
  pendingHoldCount: number;
  /** The active manual items with their newest „Stan na”. */
  manualItems: readonly ChecklistManualItem[];
  /** The uploaded accounts that have uploads, with their „dane do”. */
  uploadedAccounts: readonly ChecklistUploadedAccount[];
  /** The month's listed rows that are own-transfer gaps. */
  gapCount: number;
  /** A `closed_months` row exists for it. */
  closed: boolean;
}

/**
 * (f) — AC17: the month before `now`'s (Warsaw) when it is not closed and every item of its closing
 * checklist is ✓ — `monthChecklist`, the very list Miesiąc draws (bank data, uncategorised, pending
 * holds, manual balances, each uploaded account, gaps), so „gotowy do zamknięcia” means that Miesiąc
 * would close it at once (AC33). Key: the month (§6). Which check calls this — only the one after
 * 20:00 — is the caller's.
 */
export function decideMonthReady(input: {
  now: Date;
  previous: MonthReadyInputs;
  members: readonly Member[];
}): Notification[] {
  const month = previousMonthOf(input.now);
  const { closed, ...checklist } = input.previous;
  if (monthKind({ month, now: input.now, closed }) !== "past-open") return [];
  if (!monthChecklist({ ...checklist, month }).every((item) => item.complete)) return [];
  return toEveryone(input.members, "month_ready", month, monthReadyBody(month), monthPath(month));
}

/**
 * The checklist's uncategorised count (§4.7 of job 1, as Miesiąc counts it in
 * `src/lib/miesiac/view.ts`): `isUncategorised` over the month's visible rows. The caller reads the
 * visible rows dated in the month (`transaction_date_resolved`) that have no category, with what
 * `isUncategorised` reads; this applies the rule.
 */
export function countUncategorisedRows(
  rows: readonly Pick<SpendRow, "categoryId" | "categoryIsOwnTransfer" | "excludedFromTotals" | "paired" | "categoryOutsideTotals">[],
): number {
  return rows.filter(isUncategorised).length;
}

// ---------------------------------------------------------------------------------------------
// The scheduled check — which kinds it sends (§4.2, §7)
// ---------------------------------------------------------------------------------------------

/**
 * Everything one scheduled check (#150 P4, the run a few minutes after each scheduled sync) sends,
 * before the "once" guard: (b) and (c) at every check; (a)'s daily digest and (f) only at the check
 * after the 20:00 sync (§4.2: "(a)'s digest and (f) only at the one after 20:00") — that check is
 * the one called with `evening` set. The sender inserts each into `notification_sent` first and
 * sends only what that insert added (§6).
 */
export function decideScheduledChecks(input: {
  now: Date;
  connections: readonly ConnectionRecord[];
  runs: readonly RunRecord[];
  backups: readonly BackupRecord[];
  members: readonly Member[];
  /** The sync banners' rows (`decideBroken`'s AC23). */
  sync: SyncReadingRows;
  /** Only at the check after the 20:00 sync; `null` at the others. */
  evening: {
    previousEveningFinishedAt?: Timestamp | null;
    dailyRows: readonly DailyRow[];
    dailyTakeOvers: readonly HoldMatch[];
    previous: MonthReadyInputs;
  } | null;
}): Notification[] {
  const { now, members } = input;
  const notifications = [
    ...decideBroken({
      now,
      connections: input.connections,
      runs: input.runs,
      backups: input.backups,
      members,
      sync: input.sync,
    }),
    ...decideDeadline({ now, connections: input.connections, members }),
  ];
  if (input.evening !== null) {
    notifications.push(
      ...decideNewRowsDaily({
        now,
        previousEveningFinishedAt: input.evening.previousEveningFinishedAt,
        rows: input.evening.dailyRows,
        takeOvers: input.evening.dailyTakeOvers,
        members,
      }),
      ...decideMonthReady({ now, previous: input.evening.previous, members }),
    );
  }
  return notifications;
}
