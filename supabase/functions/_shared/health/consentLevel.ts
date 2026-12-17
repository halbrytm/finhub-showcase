/**
 * Consent days and consent levels (step 1.1 of .ai/specs/2026-09-29-job3-trust-the-data.md, §4.1).
 *
 * The spec's words:
 *   - Consent days N: whole Warsaw calendar days from today to the `consent_valid_until` date.
 *   - Levels: `14d` when N <= 14, `3d` when N <= 3, `expired` when N < 0, or when the status is
 *     `expired` or `rejected`. The most severe level that matches applies.
 *   - N = 0 reads "wygasa dziś".
 *
 * `bank_connections.consent_valid_until` is a `timestamptz`, an instant, not a calendar date
 * (`supabase/migrations/20260918210515_initial_schema.sql`, the column's own comment). "The date"
 * is therefore that instant's date in `Europe/Warsaw` (spec §4, "Time zone: Europe/Warsaw
 * throughout"), read with `warsawDate` from `../calendar.ts`, the same reading the rest of the app
 * uses for "today". N is the difference between two calendar dates, so it is a whole number by
 * construction and a summer/winter change cannot make a day 23 or 25 hours long.
 *
 * The sync marks a connection `expired` only when it next runs after the instant has passed
 * (`_shared/eb/consent.ts`, `isConsentExpired`), so on the expiry day itself a connection can be
 * `active` with N = 0 and, later the same day, `active` with the instant already behind it. N stays
 * 0 for all of that day, the level stays `3d`, and it becomes `expired` when the status does or
 * when the calendar turns over (N < 0). This file does not second-guess that; it applies the rule.
 *
 * Dependency-free with no I/O (AGENTS.md, "Domain logic goes in supabase/functions/_shared/").
 */

import { warsawDate } from "../calendar.ts";
import { toMillis, type Timestamp } from "./time.ts";

/** `bank_connections.status` (`20260918210515_initial_schema.sql`, the column's check). */
export type ConnectionStatus = "active" | "expired" | "rejected";

/** From least to most severe. "The most severe level that matches applies." */
export const CONSENT_LEVELS = ["14d", "3d", "expired"] as const;

export type ConsentLevel = (typeof CONSENT_LEVELS)[number];

/** The `14d` level starts at this many days left. */
export const CONSENT_14D_DAYS = 14;

/** The `3d` level starts at this many days left. */
export const CONSENT_3D_DAYS = 3;

const DAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** A `YYYY-MM-DD` as a day number. UTC arithmetic on the three numbers: no zone can move it. */
function dayNumber(day: string): number {
  const match = DAY_PATTERN.exec(day);
  if (!match) throw new Error(`health: not a day: ${day}`);
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) / MS_PER_DAY;
}

/** Whole calendar days from `fromDay` to `toDay` (both `YYYY-MM-DD`); negative when `toDay` is earlier. */
export function calendarDaysBetween(fromDay: string, toDay: string): number {
  return dayNumber(toDay) - dayNumber(fromDay);
}

/**
 * N: whole Warsaw calendar days from today to the consent's date. 0 on the expiry date itself,
 * negative once it has passed.
 */
export function consentDaysLeft(consentValidUntil: Timestamp, now: Date): number {
  const untilDay = warsawDate(new Date(toMillis(consentValidUntil, "consent_valid_until")));
  const today = warsawDate(new Date(toMillis(now, "now")));
  return dayNumber(untilDay) - dayNumber(today);
}

/**
 * The consent level of a connection, or `null` when its consent is more than 14 days away and the
 * status is `active`. The status counts for what it says: `expired` and `rejected` are the
 * `expired` level whatever the date is.
 */
export function consentLevel(
  connection: { status: ConnectionStatus; consentValidUntil: Timestamp },
  now: Date,
): ConsentLevel | null {
  if (connection.status === "expired" || connection.status === "rejected") return "expired";
  const days = consentDaysLeft(connection.consentValidUntil, now);
  if (days < 0) return "expired";
  if (days <= CONSENT_3D_DAYS) return "3d";
  if (days <= CONSENT_14D_DAYS) return "14d";
  return null;
}
