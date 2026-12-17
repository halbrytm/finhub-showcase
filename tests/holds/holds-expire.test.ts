/**
 * Job 5 step 1.3 — the pure expiry selection, against
 * .ai/specs/2026-09-29-job5-see-it-at-once.md:
 *
 * - AC6: "WHEN an account's hold fetch completes and a pending hold of that
 *   account is absent from it, the system shall mark that hold `expired`."
 * - Fix #54: fetch reaches the oldest pending hold, capped at 89 days;
 *   an older hold expires outright after a completed fetch.
 * - AC7: "IF an account's hold fetch fails for any reason other than a 429,
 *   THEN the system shall expire none of its holds".
 * - §8: "The hold fetch is rate-limited — No expiry".
 *
 * Every id, reference and date below is invented.
 */
import { describe, expect, it } from "vitest";

import {
  selectHoldsToExpire,
  type HoldFetchOutcome,
  type PendingHold,
} from "../../supabase/functions/_shared/holds/expire.ts";

function pending(id: string, date: string, entryReference = `ref-${id}`): PendingHold {
  return { id, entryReference, transactionDateResolved: date };
}

function completed(refs: string[], windowStart: string): HoldFetchOutcome {
  return { kind: "completed", fetchedEntryReferences: new Set(refs), windowStart };
}

const ids = (xs: PendingHold[]) => xs.map((h) => h.id).sort();

describe("AC6 — a pending hold absent from a completed fetch, inside the window, expires", () => {
  it("expires the absent hold and keeps the one the fetch returned", () => {
    const holds = [pending("h1", "2026-09-20"), pending("h2", "2026-09-21")];
    expect(ids(selectHoldsToExpire(holds, completed(["ref-h2"], "2026-09-01")))).toEqual(["h1"]);
  });

  it("is measured by entry reference, not by row id", () => {
    // The fetch returned the hold's entry_reference; the row id is not something the bank sends.
    const holds = [pending("row-uuid-1", "2026-09-20", "EREF-77")];
    expect(selectHoldsToExpire(holds, completed(["EREF-77"], "2026-09-01"))).toEqual([]);
    expect(selectHoldsToExpire(holds, completed(["row-uuid-1"], "2026-09-01"))).toEqual(holds);
  });

  it("a completed fetch that returned nothing expires every pending hold inside the window", () => {
    const holds = [pending("h1", "2026-09-02"), pending("h2", "2026-09-30")];
    expect(ids(selectHoldsToExpire(holds, completed([], "2026-09-01")))).toEqual(["h1", "h2"]);
  });

  it("a fetch returning every pending hold expires nothing", () => {
    const holds = [pending("h1", "2026-09-02"), pending("h2", "2026-09-30")];
    expect(selectHoldsToExpire(holds, completed(["ref-h1", "ref-h2", "ref-unknown"], "2026-09-01"))).toEqual([]);
  });

  it("no pending holds, nothing to expire", () => {
    expect(selectHoldsToExpire([], completed([], "2026-09-01"))).toEqual([]);
  });

  it("returns the hold objects it was given and does not mutate the input", () => {
    const holds = [pending("h1", "2026-09-20")];
    const before = JSON.stringify(holds);
    const result = selectHoldsToExpire(holds, completed([], "2026-09-01"));
    expect(result[0]).toEqual(holds[0]);
    expect(JSON.stringify(holds)).toBe(before);
  });
});

describe("AC6 / fix #54 — completed fetch expiry at and beyond the widened window", () => {
  it.each([
    ["one day before the window start", "2026-08-31", "2026-09-01", true],
    ["exactly on the window start (inside the fetched window)", "2026-09-01", "2026-09-01", true],
    ["one day after the window start", "2026-09-02", "2026-09-01", true],
    ["months older (past 89-day floor)", "2026-06-15", "2026-09-01", true],
    // month ends, leap day, DST weekend as window starts
    ["window starts Mar 1, hold on leap day Feb 29", "2028-02-29", "2028-03-01", true],
    ["window starts on leap day, hold on leap day", "2028-02-29", "2028-02-29", true],
    ["window starts Feb 28 (leap year), hold Feb 29", "2028-02-29", "2028-02-28", true],
    ["window starts Jan 1, hold Dec 31", "2026-12-31", "2027-01-01", true],
    ["window starts Oct 25 (DST), hold Oct 24", "2026-10-24", "2026-10-25", true],
    ["window starts Oct 25 (DST), hold Oct 25", "2026-10-25", "2026-10-25", true],
    ["window starts Mar 28 (DST), hold Mar 27", "2027-03-27", "2027-03-28", true],
  ])("%s", (_label, holdDate, windowStart, expires) => {
    const result = selectHoldsToExpire([pending("h1", holdDate)], completed([], windowStart));
    expect(result.map((h) => h.id)).toEqual(expires ? ["h1"] : []);
  });

  it("a hold older than the window expires when absent", () => {
    const holds = [pending("old", "2026-07-01"), pending("new", "2026-09-15")];
    expect(ids(selectHoldsToExpire(holds, completed([], "2026-09-01")))).toEqual(["new", "old"]);
  });

  it("an 89-day hold present stays pending, but an older hold expires even if returned", () => {
    const holds = [pending("floor", "2026-07-05"), pending("too-old", "2026-07-04")];
    expect(ids(selectHoldsToExpire(holds, completed(["ref-floor", "ref-too-old"], "2026-07-05")))).toEqual(["too-old"]);
  });
});

describe("AC7 — nothing expires unless the fetch completed", () => {
  it("a failed fetch expires none of the holds, however many are 'missing'", () => {
    const holds = [pending("h1", "2026-09-20"), pending("h2", "2026-09-30"), pending("h3", "2026-08-01")];
    expect(selectHoldsToExpire(holds, { kind: "failed" })).toEqual([]);
  });

  it("a fetch that failed on a later page expires nothing, even if the outcome carries the partial page-1 data", () => {
    // A caller that collected page 1's references, then failed on page 2,
    // and passed its partial state along with the failure. AC7: "for any
    // reason" — what was partially fetched must not be read as "missing".
    const partial = {
      kind: "failed",
      fetchedEntryReferences: new Set(["ref-h1"]),
      windowStart: "2026-09-01",
    } as unknown as HoldFetchOutcome;
    const holds = [pending("h1", "2026-09-20"), pending("h2", "2026-09-21")];
    expect(selectHoldsToExpire(holds, partial)).toEqual([]);

    const oddPartial = { ...partial, kind: "rate_limited" } as unknown as HoldFetchOutcome;
    expect(selectHoldsToExpire(holds, oddPartial)).toEqual([]);
  });

  it("a failed fetch with no holds is also empty, not an error", () => {
    expect(selectHoldsToExpire([], { kind: "failed" })).toEqual([]);
  });

  it("any outcome other than 'completed' (an unforeseen kind from a caller) expires nothing", () => {
    const odd = { kind: "rate_limited" } as unknown as HoldFetchOutcome;
    expect(() => selectHoldsToExpire([pending("h1", "2026-09-20")], odd)).not.toThrow();
    expect(selectHoldsToExpire([pending("h1", "2026-09-20")], odd)).toEqual([]);
  });
});
