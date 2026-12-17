/**
 * Comparing two `timestamptz` values exactly (step 1.2 of
 * .ai/specs/2026-09-29-job2-stay-current.md, §6.2: "`inserted_at > baseline`").
 *
 * Why this is not `Date.parse(a) > Date.parse(b)`. Postgres keeps microseconds and PostgREST
 * returns them (`2026-09-30T10:15:00.123456+00:00`); a JavaScript `Date` keeps milliseconds. A row
 * inserted 300 microseconds after the baseline would truncate to the same millisecond and so
 * not be "later", and the rule is a strict `>`. The value is therefore read as whole seconds
 * (exact in a `Date`) plus the fraction as an integer count of microseconds, and compared as a
 * `bigint`. Strings are never compared as text either: two offsets can name the same instant.
 *
 * Dependency-free with no I/O (AGENTS.md, "Domain logic goes in supabase/functions/_shared/").
 */

// `YYYY-MM-DD`, `T` or a space, `HH:MM:SS`, an optional fraction of at most six digits, and an
// offset: `Z`, `+HH`, `+HHMM` or `+HH:MM`. Postgres writes `2026-09-30 10:15:00.123456+00`,
// PostgREST `2026-09-30T10:15:00.123456+00:00`, `Date#toISOString` `2026-09-30T10:15:00.123Z`.
const TIMESTAMP_PATTERN =
  /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}(?::?\d{2})?)$/;

/** `Z`, `+HH`, `+HHMM` or `+HH:MM` as the `+HH:MM` form `Date.parse` accepts. */
function normaliseOffset(offset: string): string {
  if (offset === "Z") return "Z";
  const sign = offset[0]!;
  const digits = offset.slice(1).replace(":", "");
  const hours = digits.slice(0, 2);
  const minutes = digits.length > 2 ? digits.slice(2) : "00";
  return `${sign}${hours}:${minutes}`;
}

/** Microseconds since the Unix epoch. Throws on anything that is not such a timestamp: invalid
 * whatever the rule, like a negative amount in `month/net.ts`. */
export function instantMicros(value: string): bigint {
  const match = TIMESTAMP_PATTERN.exec(value);
  if (!match) throw new Error(`seen: not a timestamp with an offset: ${value}`);
  const [, date, time, fraction, offset] = match;
  const wholeSecondsMs = Date.parse(`${date}T${time}${normaliseOffset(offset!)}`);
  if (Number.isNaN(wholeSecondsMs)) throw new Error(`seen: not a valid timestamp: ${value}`);
  const microsWithinSecond = BigInt((fraction ?? "").padEnd(6, "0"));
  return BigInt(wholeSecondsMs) * 1000n + microsWithinSecond;
}

/** Negative when `a` is earlier than `b`, zero when they are the same instant, positive when
 * later. */
export function compareInstants(a: string, b: string): number {
  const left = instantMicros(a);
  const right = instantMicros(b);
  if (left === right) return 0;
  return left < right ? -1 : 1;
}
