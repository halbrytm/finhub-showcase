/**
 * Database instants compared exactly (#149 P3). Moved here from `fromSync.ts` (which re-exports it) so
 * that `decide.ts` can compare a purchase's arrival with a member's (e) moment (AC17c) without
 * importing the file that imports it.
 *
 * Dependency-free with no I/O (AGENTS.md, "Domain logic goes in supabase/functions/_shared/").
 */

/**
 * Microseconds since the epoch of a Postgres `timestamptz` as PostgREST writes it
 * (`2026-10-25T10:00:00.123456+00:00`), so two instants from the same database compare exactly —
 * a JS `Date` keeps milliseconds only. Throws on anything else.
 */
export function timestampMicros(value: string): number {
  const match = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?(?:(Z)|([+-]\d{2})(?::?(\d{2}))?)$/.exec(value);
  if (match === null) throw new Error("notify: not a timestamp");
  const [, day, time, fraction = "", utc, offsetHours, offsetMinutes = "00"] = match;
  const zone = utc === "Z" ? "Z" : `${offsetHours}:${offsetMinutes}`;
  const ms = Date.parse(`${day}T${time}${zone}`);
  if (!Number.isFinite(ms)) throw new Error("notify: not a timestamp");
  return ms * 1000 + Number(fraction.padEnd(6, "0"));
}

/** `timestampMicros`, or `null` for anything that is not such a timestamp (never throws). */
export function timestampMicrosOrNull(value: unknown): number | null {
  if (typeof value !== "string") return null;
  try {
    return timestampMicros(value);
  } catch {
    return null;
  }
}
