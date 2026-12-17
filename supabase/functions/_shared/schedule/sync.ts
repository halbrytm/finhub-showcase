/**
 * When the sync runs, as TypeScript (step 1.2 of .ai/specs/2026-09-29-job2-stay-current.md, §9;
 * brief D22): 07:00, 13:00 and 20:00 Polish local time, all year. Home shows the next of them
 * ("następna {HH:MM}", AC9, AC13) and job 3 reuses this module.
 *
 * THIS IS A MIRROR, NOT THE SOURCE. The schedule is enforced by
 * `supabase/migrations/20260929150000_local_time_schedule.sql`, which this file must agree with.
 * It is mirrored in exactly these places there, and the drift test (spec §9) compares each with
 * the constant named beside it:
 *   - `private.sync_due_at`: `extract(hour from p_at at time zone 'Europe/Warsaw')::int in
 *     (7, 13, 20)`                                   <-> `SYNC_TIME_ZONE` and `SYNC_HOURS`;
 *   - the `cron.schedule('finhub-sync', '0 5,6,11,12,18,19 * * *', ...)` call
 *                                                    <-> `SYNC_CRON_SCHEDULE`
 *     (from `SYNC_CRON_UTC_HOURS` and `SYNC_MINUTE`).
 * The gate in SQL tests only the hour; the job fires at minute 0, so a due instant is always
 * `HH:00`. If the owner moves an hour, both places change in the same step.
 *
 * Dependency-free with no I/O (AGENTS.md, "Domain logic goes in supabase/functions/_shared/").
 * There is no clock: `now` is an input.
 */

import { APP_TIME_ZONE } from "../calendar.ts";

/** The zone the schedule is read in: `Europe/Warsaw`, following CET and CEST. Mirrors the zone in
 * `private.sync_due_at`. */
export const SYNC_TIME_ZONE = APP_TIME_ZONE;

/** The local hours at which a run is due, ascending. Mirrors `in (7, 13, 20)` in
 * `private.sync_due_at`. */
export const SYNC_HOURS = [7, 13, 20] as const;

/** The minute of the hour a run fires at: the `0` of the cron pattern. */
export const SYNC_MINUTE = 0;

/**
 * The UTC hours the `finhub-sync` job fires at: every hour that is one of `SYNC_HOURS` in Warsaw
 * under either offset, UTC+1 (CET) or UTC+2 (CEST). The gate in the database lets three of the six
 * firings a day through. Derived, so that it cannot disagree with `SYNC_HOURS`; the migration
 * spells it out as `5,6,11,12,18,19`.
 */
export const SYNC_CRON_UTC_HOURS: readonly number[] = [
  ...new Set(SYNC_HOURS.flatMap((hour) => [hour - 2, hour - 1].map((utc) => (utc + 24) % 24))),
].sort((a, b) => a - b);

/** The cron expression of the `finhub-sync` job, as the migration writes it. */
export const SYNC_CRON_SCHEDULE = `${SYNC_MINUTE} ${SYNC_CRON_UTC_HOURS.join(",")} * * *`;

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

const WALL_CLOCK_FORMAT = new Intl.DateTimeFormat("en-CA", {
  timeZone: SYNC_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

/** The zone's clock reading at an instant, written as if it were UTC (milliseconds since the
 * epoch). Subtracting the instant from it gives the zone's offset at that instant. */
function wallClockAsUtcMs(instantMs: number): number {
  const parts = WALL_CLOCK_FORMAT.formatToParts(new Date(instantMs));
  const part = (type: string): number => {
    const value = parts.find((entry) => entry.type === type)?.value;
    if (value === undefined) throw new Error(`schedule: could not read the ${type} of the clock`);
    return Number(value);
  };
  // Some engines write midnight as 24 under hour12: false; hourCycle h23 should not, but the
  // reading must not depend on it.
  return Date.UTC(
    part("year"),
    part("month") - 1,
    part("day"),
    part("hour") % 24,
    part("minute"),
    part("second"),
  );
}

/**
 * The instant at which the zone's clock reads `wallAsUtcMs`, or `null` when it never does (a
 * reading inside a spring-forward gap). The offset is found by iteration: guess the reading as a
 * UTC instant, measure the offset there, move the guess by it, and repeat until it is stable. The
 * hours in `SYNC_HOURS` are well clear of the 02:00/03:00 changeover, so they always resolve; a
 * future hour inside the gap would return `null` and `nextSyncAfter` would skip that day's run.
 */
function instantOfWallClock(wallAsUtcMs: number): number | null {
  let guess = wallAsUtcMs;
  for (let step = 0; step < 3; step += 1) {
    const next = wallAsUtcMs - (wallClockAsUtcMs(guess) - guess);
    if (next === guess) break;
    guess = next;
  }
  return wallClockAsUtcMs(guess) === wallAsUtcMs ? guess : null;
}

/**
 * The next scheduled run strictly after `now`: at exactly 13:00:00 the 13:00 run is not "next",
 * 20:00 is. Across a clock change the wall time is what holds (the run is 07:00 on the owner's
 * clock), so the distance in real time to it is an hour more or less on those two nights.
 */
export function nextSyncAfter(now: Date): Date {
  const nowMs = now.getTime();
  if (Number.isNaN(nowMs)) throw new Error("schedule: now is not a valid date");
  const todayStartWall = Math.floor(wallClockAsUtcMs(nowMs) / DAY_MS) * DAY_MS;
  // Today's three, then tomorrow's three: the first of tomorrow's always follows `now`. The third
  // day is slack against a due hour that falls in a clock-change gap and is skipped.
  for (let day = 0; day <= 2; day += 1) {
    for (const hour of SYNC_HOURS) {
      const wall = todayStartWall + day * DAY_MS + hour * HOUR_MS + SYNC_MINUTE * MINUTE_MS;
      const at = instantOfWallClock(wall);
      if (at !== null && at > nowMs) return new Date(at);
    }
  }
  throw new Error("schedule: no run found in the next three days");
}
