/**
 * The transaction fetch window, per spec §7.1: a connection's first run
 * asks for the widest window Enable Banking will serve (Lazur rolls a
 * twelve-month history; asking for more is harmless and is what makes the
 * "fetch wide, filter late" decision real — docs/decisions.md, 2026-09-17).
 * Every run after that overlaps the previous sync by 7 days, because banks
 * book late.
 *
 * Pure and clock-injected: `now` and `lastSuccessfulSyncAt` are parameters,
 * never `Date.now()` or a database read, so this is testable without I/O.
 * Not used when an account's chain is resuming a broken run — D1.4-B: a
 * resumed run replays the `date_from` its resume state was stored with,
 * never a value recomputed here.
 *
 * Iskra spec §7 (AC2): the first run's start is per bank — a bank listed in
 * `FIRST_RUN_DATE_FROM` asks from that date instead of 730 days back. The
 * overlap after the first success is the same for every bank.
 */
import { FIRST_RUN_DATE_FROM } from "./consent.ts";

/** Lazur's rolling window is twelve months; 730 days is the widest the
 * spike ever asked for (spike/eb/eb.py: `_date_months_ago(24)`). */
const FIRST_RUN_WINDOW_DAYS = 730;

/** The observed booking lag at Lazur is at most 5 days over 1789
 * transactions (AGENTS.md); 7 covers it with margin either bank. */
const OVERLAP_DAYS = 7;

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** Returns a `date_from` value in the shape Enable Banking expects,
 * `YYYY-MM-DD` (spike/eb/eb.py:737-743, `_date_months_ago`).
 * `institutionName` is `bank_connections.institution_name`; omitted, or a
 * bank with no first-run entry, gives the default 730-day first run. */
export function computeWindowDateFrom(
  lastSuccessfulSyncAt: Date | null,
  now: Date,
  institutionName?: string,
): string {
  if (lastSuccessfulSyncAt === null) {
    const bankStart = institutionName === undefined ? undefined : FIRST_RUN_DATE_FROM[institutionName];
    if (bankStart !== undefined) return bankStart;
    return new Date(now.getTime() - FIRST_RUN_WINDOW_DAYS * MS_PER_DAY).toISOString().slice(0, 10);
  }
  return new Date(lastSuccessfulSyncAt.getTime() - OVERLAP_DAYS * MS_PER_DAY).toISOString().slice(0, 10);
}
