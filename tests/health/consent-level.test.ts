/**
 * §4.1 consent days and levels of .ai/specs/2026-09-29-job3-trust-the-data.md (job 3 step 1.1):
 *   "Consent days N: whole Warsaw calendar days from today to the consent_valid_until date.
 *    Levels: 14d when N <= 14, 3d when N <= 3, expired when N < 0, or when the status is expired or
 *    rejected. The most severe level that matches applies. N = 0 reads 'wygasa dziś'."
 *
 * Every instant is written with its Warsaw offset (+01:00 CET, +02:00 CEST). Times near midnight
 * are chosen so that a UTC date, or elapsed-hours/24, gives a different N than the Warsaw calendar.
 * 2026 summer time starts 2026-03-29 and ends 2026-10-25. All values invented.
 */
import { describe, expect, it } from "vitest";

import {
  consentDaysLeft,
  consentLevel,
} from "../../supabase/functions/_shared/health/consentLevel.ts";

const active = (consentValidUntil: string) => ({ status: "active" as const, consentValidUntil });

function check(now: string, until: string, n: number, level: "14d" | "3d" | "expired" | null) {
  const at = new Date(now);
  expect(consentDaysLeft(until, at)).toBe(n);
  expect(consentLevel(active(until), at)).toBe(level);
}

describe("consent levels at N = 15, 14, 4, 3, 0, -1 (summer, just after Warsaw midnight)", () => {
  // Warsaw 11 July 00:30 is still 10 July in UTC.
  const now = "2026-07-11T00:30:00+02:00";
  it("N = 15 -> no level", () => check(now, "2026-07-26T23:30:00+02:00", 15, null));
  it("N = 14 -> 14d", () => check(now, "2026-07-25T23:30:00+02:00", 14, "14d"));
  it("N = 4 -> 14d", () => check(now, "2026-07-15T23:30:00+02:00", 4, "14d"));
  it("N = 3 -> 3d", () => check(now, "2026-07-14T23:30:00+02:00", 3, "3d"));
  it("N = 0 -> 3d (wygasa dziś)", () => check(now, "2026-07-11T23:30:00+02:00", 0, "3d"));
  it("N = -1 -> expired", () => check(now, "2026-07-10T23:30:00+02:00", -1, "expired"));
});

describe("consent levels at N = 15, 14, 4, 3, 0, -1 (winter, just before Warsaw midnight)", () => {
  // Warsaw 10 January 23:59 is 22:59 UTC: the same date, but late in the day.
  const now = "2026-01-10T23:59:00+01:00";
  it("N = 15 -> no level (only 14 days and minutes of elapsed time)", () =>
    check(now, "2026-01-25T00:01:00+01:00", 15, null));
  it("N = 14 -> 14d", () => check(now, "2026-01-24T00:01:00+01:00", 14, "14d"));
  it("N = 4 -> 14d", () => check(now, "2026-01-14T00:01:00+01:00", 4, "14d"));
  it("N = 3 -> 3d", () => check(now, "2026-01-13T00:01:00+01:00", 3, "3d"));
  it("N = 0 -> 3d", () => check(now, "2026-01-10T23:59:30+01:00", 0, "3d"));
  it("N = 0 also when the instant already passed earlier today", () =>
    check(now, "2026-01-10T00:01:00+01:00", 0, "3d"));
  it("N = -1 -> expired", () => check(now, "2026-01-09T23:59:00+01:00", -1, "expired"));
  it("N = -1 thirty-one seconds after a consent that ended at 23:59:59", () =>
    check("2026-01-11T00:00:30+01:00", "2026-01-10T23:59:59+01:00", -1, "expired"));
});

describe("across the autumn change (2026-10-25, a 25-hour day in Warsaw)", () => {
  it("24 h of elapsed time inside the 25-hour day is still N = 0", () =>
    check("2026-10-25T00:30:00+02:00", "2026-10-25T23:30:00+01:00", 0, "3d"));
  it("one hour of elapsed time across midnight is N = 1", () =>
    check("2026-10-24T23:30:00+02:00", "2026-10-25T00:30:00+02:00", 1, "3d"));
  it("N = 3 across the change (just over 4 x 24 h elapsed) -> 3d", () =>
    check("2026-10-23T00:10:00+02:00", "2026-10-26T23:50:00+01:00", 3, "3d"));
  it("N = 4 across the change -> 14d", () =>
    check("2026-10-23T00:10:00+02:00", "2026-10-27T00:10:00+01:00", 4, "14d"));
  it("N = 14 across the change -> 14d", () =>
    check("2026-10-20T12:00:00+02:00", "2026-11-03T23:30:00+01:00", 14, "14d"));
  it("N = 15 across the change -> no level", () =>
    check("2026-10-20T12:00:00+02:00", "2026-11-04T00:30:00+01:00", 15, null));
  it("N = -1 just after the change -> expired", () =>
    check("2026-10-26T00:30:00+01:00", "2026-10-25T23:30:00+01:00", -1, "expired"));
});

describe("across the spring change (2026-03-29, a 23-hour day in Warsaw)", () => {
  it("23 h of elapsed time from midnight to midnight is N = 1", () =>
    check("2026-03-29T00:00:00+01:00", "2026-03-30T00:00:00+02:00", 1, "3d"));
  it("22 h inside the 23-hour day is N = 0", () =>
    check("2026-03-29T00:30:00+01:00", "2026-03-29T23:30:00+02:00", 0, "3d"));
  it("N = 14 across the change -> 14d", () =>
    check("2026-03-15T23:30:00+01:00", "2026-03-29T00:30:00+01:00", 14, "14d"));
  it("N = 15 across the change, exactly 14 x 24 h elapsed -> no level", () =>
    check("2026-03-15T23:30:00+01:00", "2026-03-30T00:30:00+02:00", 15, null));
  it("N = 3 across the change (under 3 x 24 h elapsed) -> 3d", () =>
    check("2026-03-26T23:30:00+01:00", "2026-03-29T23:30:00+02:00", 3, "3d"));
  it("N = 4 across the change -> 14d", () =>
    check("2026-03-26T23:30:00+01:00", "2026-03-30T00:30:00+02:00", 4, "14d"));
  it("N = -1 just after the change -> expired", () =>
    check("2026-03-30T00:30:00+02:00", "2026-03-29T23:30:00+02:00", -1, "expired"));
});

describe("the status makes the level expired whatever N is", () => {
  const now = new Date("2026-07-11T12:00:00+02:00");
  const farFuture = "2027-01-01T12:00:00+01:00";
  const near = "2026-07-12T12:00:00+02:00";
  it.each(["expired", "rejected"] as const)("%s, consent 6 months away -> expired", (status) => {
    expect(consentLevel({ status, consentValidUntil: farFuture }, now)).toBe("expired");
  });
  it.each(["expired", "rejected"] as const)("%s, consent 1 day away -> expired (most severe)", (status) => {
    expect(consentLevel({ status, consentValidUntil: near }, now)).toBe("expired");
  });
  it("active, consent 6 months away -> no level", () => {
    expect(consentLevel(active(farFuture), now)).toBeNull();
  });
});

it("accepts a UTC 'Z' string from PostgREST and reads its Warsaw date", () => {
  // 2026-07-25T22:30Z is Warsaw 26 July 00:30: N = 15 from Warsaw 11 July.
  expect(consentDaysLeft("2026-07-25T22:30:00Z", new Date("2026-07-11T12:00:00+02:00"))).toBe(15);
  expect(consentLevel(active("2026-07-25T22:30:00Z"), new Date("2026-07-11T12:00:00+02:00"))).toBeNull();
});
