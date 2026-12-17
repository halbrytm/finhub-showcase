import { describe, expect, it } from "vitest";
import {
  holdEntryReferences,
  holdFetchDateFrom,
  holdFetchDateFromFor,
  holdPairingWindows,
} from "../../supabase/functions/_shared/holds/window.ts";

describe("job 5 §4.1 hold windows and fetched-reference evidence", () => {
  it("fetches exactly 30 calendar days before the run date, including a month boundary", () => {
    expect(holdFetchDateFrom(new Date("2026-10-02T12:00:00Z"))).toBe("2026-09-02");
    expect(holdFetchDateFrom(new Date("2027-03-01T12:00:00Z"))).toBe("2027-01-30");
  });

  it("fix #54: uses 30 days without holds, the oldest 50-day hold, and the 89-day floor for a 120-day hold", () => {
    const now = new Date("2026-10-02T12:00:00Z");
    expect(holdFetchDateFromFor(now, [])).toBe("2026-09-02");
    expect(holdFetchDateFromFor(now, ["2026-09-20", "2026-08-13"])).toBe("2026-08-13");
    expect(holdFetchDateFromFor(now, ["2026-06-04"])).toBe("2026-07-05");
    expect(holdFetchDateFromFor(now, ["2026-07-05"])).toBe("2026-07-05");
  });

  // Round 2: decision 6 is withdrawn. AC3 "inserted within the last 3 days"
  // is a span of time before the run's instant, not a calendar date: exactly
  // 3 x 24 h, to the millisecond, whatever the time of day or the DST date.
  it("AC3: the insertion bound is the run instant minus exactly 3 days, an instant, not a booking date", () => {
    for (const now of ["2026-10-02T12:00:00.000Z", "2026-10-02T00:00:00.001Z", "2026-03-30T23:59:59.999Z", "2026-10-25T01:30:00.000Z"]) {
      const windows = holdPairingWindows(new Date(now));
      expect(Date.parse(windows.eligibleInsertedFrom)).toBe(Date.parse(now) - 3 * 24 * 60 * 60 * 1000);
      expect(windows).not.toHaveProperty("eligibleBookedFrom");
    }
    expect(holdPairingWindows(new Date("2026-10-02T12:00:00.000Z")).eligibleInsertedFrom).toBe("2026-09-29T12:00:00.000Z");
  });

  it("an absent HOLD reference cannot be invented by a BOOK row mixed into a hold page", () => {
    expect(holdEntryReferences({ transactions: [
      { status: "HOLD", entry_reference: "invented-one" },
      { status: "BOOK", entry_reference: "invented-book" },
      { status: "HOLD", entry_reference: "" },
      { status: "HOLD" },
    ] })).toEqual(["invented-one"]);
  });
});
