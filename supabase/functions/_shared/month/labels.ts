/**
 * The words of the Miesiąc screen that depend on a month or a clock (step 4.2 of
 * .ai/specs/2026-09-29-job1-close-the-month.md, §4.7, frames 12 and 13): "1–29 września", "we
 * wrześniu", "Zamknij wrzesień", "Dane z banków do 31.08", and the line under that checklist item.
 * Pure Polish text over a month key, so that the screen holds no grammar and no date arithmetic.
 *
 * Dependency-free with no I/O (AGENTS.md, "Domain logic goes in supabase/functions/_shared/").
 * `Intl` is used only for the Warsaw clock, as `calendar.ts` and `checklist.ts` use it; the
 * month names are spelled out, not read from ICU, which differs between Deno, Node and a browser.
 *
 * Which Polish case each form is in, because the frames use all four:
 *   - nominative  `wrzesień`  — "za wrzesień", "Zamknij wrzesień" (the accusative of an inanimate
 *     masculine noun is its nominative, and so it is for all twelve months), "vs sierpień";
 *   - genitive    `września`  — "1–29 września", "Zmiana liczona do sierpnia";
 *   - locative    `wrześniu`  — "we wrześniu", "w październiku".
 */

import { isMonthKey, warsawDate } from "../calendar.ts";
import { newestConnectionPerInstitution } from "../health/freshness.ts";
import { toMillis } from "../health/time.ts";
import { bankDataFreshnessThreshold, type ChecklistConnection } from "./checklist.ts";

const NOMINATIVE = [
  "styczeń",
  "luty",
  "marzec",
  "kwiecień",
  "maj",
  "czerwiec",
  "lipiec",
  "sierpień",
  "wrzesień",
  "październik",
  "listopad",
  "grudzień",
] as const;

const GENITIVE = [
  "stycznia",
  "lutego",
  "marca",
  "kwietnia",
  "maja",
  "czerwca",
  "lipca",
  "sierpnia",
  "września",
  "października",
  "listopada",
  "grudnia",
] as const;

/** After "w", or after "we" where the month begins with a "w" and a consonant (wrzesień). */
const LOCATIVE = [
  "w styczniu",
  "w lutym",
  "w marcu",
  "w kwietniu",
  "w maju",
  "w czerwcu",
  "w lipcu",
  "w sierpniu",
  "we wrześniu",
  "w październiku",
  "w listopadzie",
  "w grudniu",
] as const;

function monthIndex(month: string): number {
  if (!isMonthKey(month)) throw new Error(`labels: not a month key: ${month}`);
  return Number(month.slice(5, 7)) - 1;
}

/** The entry for `month` in one of the twelve-entry tables above. */
function formOf(table: readonly string[], month: string): string {
  const form = table[monthIndex(month)];
  if (form === undefined) throw new Error(`labels: no form for ${month}`);
  return form;
}

/** `wrzesień`: lowercase, as it follows another word ("Zamknij wrzesień", "za wrzesień"). */
export function monthNominative(month: string): string {
  return formOf(NOMINATIVE, month);
}

/** `września`: "1–29 września", "do sierpnia". */
export function monthGenitive(month: string): string {
  return formOf(GENITIVE, month);
}

/** `we wrześniu`, `w październiku`: the preposition included, because it changes with the month. */
export function inMonth(month: string): string {
  return formOf(LOCATIVE, month);
}

/** The number of days in `month`, 28 to 31: the last day a month's rows can carry. */
export function lastDayOfMonth(month: string): number {
  const index = monthIndex(month);
  const year = Number(month.slice(0, 4));
  // Day 0 of the next month is the last day of this one.
  return new Date(Date.UTC(year, index + 1, 0)).getUTCDate();
}

/** What kind of month the header line describes. The fourth kind, `future`, is never shown:
 * `resolveMonth` pulls every address back to the current month. */
export type PeriodKind = "current" | "past-open" | "past-closed";

/**
 * The line under the month on Miesiąc (§4.7):
 *   - current:  `do dziś · 1–29 września, miesiąc w toku`
 *   - past, open:  `cały miesiąc · 1–31 sierpnia · otwarty`
 *   - past, closed:  `cały miesiąc · 1–31 sierpnia · zamknięty` (the closed month's own screen is
 *     step 4.4's; the word is the counterpart of "otwarty" in the same place)
 *
 * `today` is the Warsaw date, `YYYY-MM-DD`, used only for a current month.
 */
export function periodLine(input: { month: string; kind: PeriodKind; today: string }): string {
  const genitive = monthGenitive(input.month);
  if (input.kind === "current") {
    return `do dziś · 1–${Number(input.today.slice(8, 10))} ${genitive}, miesiąc w toku`;
  }
  const state = input.kind === "past-open" ? "otwarty" : "zamknięty";
  return `cały miesiąc · 1–${lastDayOfMonth(input.month)} ${genitive} · ${state}`;
}

function twoDigits(value: number): string {
  return String(value).padStart(2, "0");
}

/** `31.08`: the first line of the checklist's bank item (frame 13). */
export function dayAndMonth(month: string, day: number): string {
  return `${twoDigits(day)}.${month.slice(5, 7)}`;
}

/** "Dane z banków do 31.08" (§4.7, AC31): the item is about the month's last day. */
export function bankDataTitle(month: string): string {
  return `Dane z banków do ${dayAndMonth(month, lastDayOfMonth(month))}`;
}

const WARSAW_TIME_FORMAT = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Warsaw",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function previousDay(day: string): string {
  return new Date(Date.parse(`${day}T00:00:00.000Z`) - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

/**
 * An instant's time of day on the Warsaw clock, no leading zero on the hour: `7:00`, `13:05`
 * (owner, 2026-10-02; job 2 §4.1, job 3 §4).
 */
export function clockTime(instantMs: number): string {
  return WARSAW_TIME_FORMAT.format(new Date(instantMs)).replace(/^0/, "");
}

/** `dziś 13:00`, `wczoraj 20:00`, or `28.09 7:00`: an instant on the Warsaw clock, as the frame
 * writes "zsynchronizowano dziś 13:00". The hour has no leading zero (owner, 2026-10-02). */
export function syncMoment(instantMs: number, now: Date): string {
  const instant = new Date(instantMs);
  const day = warsawDate(instant);
  const today = warsawDate(now);
  const time = clockTime(instantMs);
  if (day === today) return `dziś ${time}`;
  if (day === previousDay(today)) return `wczoraj ${time}`;
  return `${day.slice(8, 10)}.${day.slice(5, 7)} ${time}`;
}

/**
 * The line under "Dane z banków do {last day}" (frame 13: "zsynchronizowano dziś 13:00"). The item
 * itself is `isBankDataComplete`'s; this only says why, using the same reading of the connections
 * (`newestConnectionPerInstitution`, the same threshold).
 *   - every bank passes:  the oldest of their last syncs, because the item is only as fresh as it;
 *   - no connection at all, or the first bank that fails, named, with the reason.
 */
export function bankDataNote(input: {
  connections: readonly ChecklistConnection[];
  month: string;
  now: Date;
}): string {
  if (input.connections.length === 0) return "brak podłączonego banku";

  const thresholdMs = bankDataFreshnessThreshold(input.month).getTime();
  const newest = newestConnectionPerInstitution(input.connections);

  let oldestSyncMs = Number.POSITIVE_INFINITY;
  for (const connection of newest) {
    if (connection.status !== "active") {
      return `${connection.institutionName}: połączenie nieaktywne`;
    }
    if (connection.lastSuccessfulSyncAt === null) {
      return `${connection.institutionName}: jeszcze bez synchronizacji`;
    }
    const syncMs = toMillis(
      connection.lastSuccessfulSyncAt,
      `lastSuccessfulSyncAt of connection ${connection.id}`,
    );
    if (syncMs <= thresholdMs) {
      const needed = warsawDate(new Date(thresholdMs));
      return `${connection.institutionName}: ostatnia synchronizacja ${syncMoment(syncMs, input.now)}, wymagana od ${needed.slice(8, 10)}.${needed.slice(5, 7)}`;
    }
    oldestSyncMs = Math.min(oldestSyncMs, syncMs);
  }
  return `zsynchronizowano ${syncMoment(oldestSyncMs, input.now)}`;
}
