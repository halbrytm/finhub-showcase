/**
 * `{next}` of a sync banner (sync errors told apart, .ai/specs/2026-11-06-sync-errors-told-apart.md,
 * §4.1, decision 15; task SE1): the first scheduled slot the connection's access budget would let
 * through.
 *
 * The budget's own rule is `claim_connection_access`'s
 * (`supabase/migrations/20260919162115_connection_access_budget.sql`, lines 96-101): a claim at
 * `p_now` is refused when 4 or more `connection_accesses.accessed_at` are strictly after
 * `p_now - 24 hours`. This file does not redo that rule's arithmetic with a second meaning: it
 * asks it of each scheduled slot, taking the slot as `p_now` (the real claim comes seconds later,
 * which can only make the window start later, so a slot that passes here is not refused by a
 * claim at the slot itself).
 *
 * Only accesses up to `now` are read: a banner is about what happened, and a caller that read the
 * table later would otherwise count the future. The strict 24 hours are unchanged (/cto, 2026-11-06:
 * the bank's own window is not measured, and a 429 would cost the rest of the day's accesses).
 *
 * Dependency-free with no I/O (AGENTS.md, "Domain logic goes in supabase/functions/_shared/").
 */

import { warsawDate } from "../calendar.ts";
import { clockTime } from "../month/labels.ts";
import { nextSyncAfter } from "../schedule/sync.ts";
import { calendarDaysBetween } from "./consentLevel.ts";
import { toMillis, type Timestamp } from "./time.ts";

/** The budget's size: a claim is refused when this many accesses lie in the window (`v_used >= 4`). */
export const ACCESS_BUDGET = 4;

/** The budget's rolling window (`interval '24 hours'`, never a calendar day). */
export const ACCESS_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * Slots examined at most. The loop provably ends far sooner: with every access at or before `now`,
 * any slot at or after `now + 24 h` has no access inside its window, and the schedule has a slot
 * in every 11 hours, so a slot is found within about five slots of `now`.
 */
const MAX_SLOTS = 16;

/**
 * The first scheduled slot strictly after `now` at which fewer than 4 of the accesses lie strictly
 * after `slot - 24 h`. `accessedAt` may hold any times, newest or oldest, and times after `now`
 * are ignored.
 */
export function nextAttemptSlot(accessedAt: readonly Timestamp[], now: Date): Date {
  const nowMs = toMillis(now, "now");
  const accesses = accessedAt
    .map((at) => toMillis(at, "accessed_at"))
    .filter((ms) => ms <= nowMs);
  let slot = nextSyncAfter(now);
  for (let tried = 1; tried < MAX_SLOTS; tried += 1) {
    const windowStart = slot.getTime() - ACCESS_WINDOW_MS;
    const used = accesses.filter((ms) => ms > windowStart).length;
    if (used < ACCESS_BUDGET) return slot;
    slot = nextSyncAfter(slot);
  }
  // Unreachable by the bound above; the last slot examined rather than a throw, because a throw
  // here would take a whole screen down for a sentence.
  return slot;
}

/**
 * The banner form `{day} o {H:MM}`: `dziś o 13:00`, `jutro o 7:00`. A slot further than tomorrow
 * (only after a burst of manual runs late in the evening) reads `{dd.mm} o {H:MM}`, the date form the
 * app already uses in `syncMoment` — the spec names no word for it (decided in SE1, reported).
 */
export function nextAttemptText(slot: Date, now: Date): string {
  const days = calendarDaysBetween(warsawDate(now), warsawDate(slot));
  const time = clockTime(slot.getTime());
  if (days === 0) return `dziś o ${time}`;
  if (days === 1) return `jutro o ${time}`;
  const day = warsawDate(slot);
  return `${day.slice(8, 10)}.${day.slice(5, 7)} o ${time}`;
}

/** `{next}` for a connection with these accesses: `nextAttemptText` of `nextAttemptSlot`. */
export function nextAttemptLine(accessedAt: readonly Timestamp[], now: Date): string {
  return nextAttemptText(nextAttemptSlot(accessedAt, now), now);
}
