/**
 * The buckets of usage events (#120; `.ai/design/usage-events.md` §0, §2): a count, a scroll offset,
 * a search length or an age in hours never leaves as a number, only as one of these labels.
 *
 * Dependency-free with no I/O (AGENTS.md, "Domain logic goes in supabase/functions/_shared/").
 *
 * Each function returns `null` for a value it cannot place (negative, not finite): the caller then
 * leaves the property out rather than send a guess.
 */

/** §0 "a count goes as a bucket". Every property §2 calls "bucket" without naming another. */
export const COUNT_BUCKETS = ["0", "1", "2-5", "6-20", "21+"] as const;
/** §0 `scrolled_before`, in CSS px (pt on the phone). */
export const SCROLL_BUCKETS = ["0", "1-200", "201-600", "600+"] as const;
/** §2 `search_settled.length`, in characters. */
export const SEARCH_LENGTH_BUCKETS = ["1", "2-3", "4-8", "9+"] as const;
/** §2 `app_opened.hours_since_last`. */
export const HOURS_BUCKETS = ["<1", "1-6", "6-24", "24+"] as const;
/** §2 „Added 2026-10-24” `savings_chart.months_back`: how many months before the current one; `12+`
 * added 2026-10-25 (savings history beyond 12 months: a selected month or a panned window's end). */
export const MONTHS_BACK_BUCKETS = ["0", "1-3", "4-11", "12+"] as const;
/** §2 „Added 2026-10-24” (#146) `notification_setting_changed`: (e)'s threshold, in złoty. */
export const THRESHOLD_BUCKETS = ["<500", "500-999", "1000-1999", "2000+"] as const;

/** §2 „Transaction context” `tx_amount`, in whole units of the row's own currency. */
export const TX_AMOUNT_BUCKETS = ["<50", "50-199", "200-999", "1000+"] as const;
/** §2 „Transaction context” `tx_age_days`: days from the row's date to today. */
export const TX_AGE_BUCKETS = ["0", "1-2", "3-7", "8-31", "32+"] as const;

/** „CZĘŚCI — added 2026-11-09” `flow_ended` `split` `part_comments`: how many part comments a save changed. */
export const PART_COMMENTS_BUCKETS = ["0", "1", "2+"] as const;

export type CountBucket = (typeof COUNT_BUCKETS)[number];
export type ScrollBucket = (typeof SCROLL_BUCKETS)[number];
export type SearchLengthBucket = (typeof SEARCH_LENGTH_BUCKETS)[number];
export type HoursBucket = (typeof HOURS_BUCKETS)[number];
export type MonthsBackBucket = (typeof MONTHS_BACK_BUCKETS)[number];
export type PartCommentsBucket = (typeof PART_COMMENTS_BUCKETS)[number];
export type ThresholdBucket = (typeof THRESHOLD_BUCKETS)[number];
export type TxAmountBucket = (typeof TX_AMOUNT_BUCKETS)[number];
export type TxAgeBucket = (typeof TX_AGE_BUCKETS)[number];

/** A count of things: a non-negative integer. `0`, `1`, `2-5`, `6-20`, `21+`. */
export function countBucket(count: number): CountBucket | null {
  if (!Number.isSafeInteger(count) || count < 0) return null;
  if (count === 0) return "0";
  if (count === 1) return "1";
  if (count <= 5) return "2-5";
  if (count <= 20) return "6-20";
  return "21+";
}

/** How many part comments one editor save changed: `0`, `1`, `2+`. */
export function partCommentsBucket(count: number): PartCommentsBucket | null {
  if (!Number.isSafeInteger(count) || count < 0) return null;
  return count === 0 ? "0" : count === 1 ? "1" : "2+";
}

/** How far the screen was scrolled. The ranges are whole pixels, inclusive at both ends, so 600 is
 * `201-600` and `600+` starts at 601; a fractional offset (a scroll position can be one) is rounded
 * to the nearest whole pixel first. */
export function scrollBucket(offset: number): ScrollBucket | null {
  if (!Number.isFinite(offset) || offset < 0) return null;
  const px = Math.round(offset);
  if (px === 0) return "0";
  if (px <= 200) return "1-200";
  if (px <= 600) return "201-600";
  return "600+";
}

/** The length of a non-empty typed query, in characters. An empty query is not a search
 * (§2 `search_settled` is sent only for a non-empty one), so 0 has no bucket. */
export function searchLengthBucket(length: number): SearchLengthBucket | null {
  if (!Number.isSafeInteger(length) || length < 1) return null;
  if (length === 1) return "1";
  if (length <= 3) return "2-3";
  if (length <= 8) return "4-8";
  return "9+";
}

/** An age in hours, which is continuous, so the ranges are half-open: `<1` is [0, 1), `1-6` is
 * [1, 6), `6-24` is [6, 24) and `24+` is 24 and over. */
export function hoursBucket(hours: number): HoursBucket | null {
  if (!Number.isFinite(hours) || hours < 0) return null;
  if (hours < 1) return "<1";
  if (hours < 6) return "1-6";
  if (hours < 24) return "6-24";
  return "24+";
}

/** Months before the current one on the savings chart: `0` is the current month, `1-3`, `4-11`, and
 * `12+` for a month (or a panned window's end) a year back or more, which panning reaches (2026-10-25). */
export function monthsBackBucket(months: number): MonthsBackBucket | null {
  if (!Number.isSafeInteger(months) || months < 0) return null;
  if (months === 0) return "0";
  if (months <= 3) return "1-3";
  if (months <= 11) return "4-11";
  return "12+";
}

/** (e)'s threshold, given in grosze (integer minor units), as a bucket of whole złoty: `<500` is
 * below 500 zł, `500-999` is [500, 1000) zł, `1000-1999` is [1000, 2000) zł, `2000+` is 2000 zł and
 * over. Compared in grosze, so 999,99 zł is `500-999`. Zero or less is no threshold, so no bucket. */
export function thresholdBucket(minor: number): ThresholdBucket | null {
  if (!Number.isSafeInteger(minor) || minor <= 0) return null;
  if (minor < 50_000) return "<500";
  if (minor < 100_000) return "500-999";
  if (minor < 200_000) return "1000-1999";
  return "2000+";
}

/** An amount in minor units (grosze, cents) as a bucket of whole units of its own currency: `<50` is
 * below 50, `50-199` is [50, 200), `200-999` is [200, 1000), `1000+` is 1000 and over. Compared in
 * minor units, so 49,99 is `<50`. Amounts are unsigned (AGENTS.md); a negative or non-integer has no
 * bucket. */
export function txAmountBucket(minor: number): TxAmountBucket | null {
  if (!Number.isSafeInteger(minor) || minor < 0) return null;
  if (minor < 5_000) return "<50";
  if (minor < 20_000) return "50-199";
  if (minor < 100_000) return "200-999";
  return "1000+";
}

/** Whole days from a row's date to today: `0`, `1-2`, `3-7`, `8-31`, `32+`. A date in the future (a
 * hold dated ahead) is `0`. */
export function txAgeBucket(days: number): TxAgeBucket | null {
  if (!Number.isSafeInteger(days)) return null;
  if (days <= 0) return "0";
  if (days <= 2) return "1-2";
  if (days <= 7) return "3-7";
  if (days <= 31) return "8-31";
  return "32+";
}
