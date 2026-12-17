import { describe, expect, it } from "vitest";
import {
  checklistItems,
  closingEligibility,
  isBankDataComplete,
  isUncategorisedComplete,
  monthKind,
  type ChecklistConnection,
  type ChecklistItem,
  type MonthKind,
} from "../../supabase/functions/_shared/month/checklist.ts";

// Step 4.2a of .ai/specs/2026-09-29-job1-close-the-month.md: §4.7, AC31, AC33, AC34, AC35, §8.
// Every value is invented. Every instant below is derived by hand from the criterion's words
// ("the end of that month plus 2 days", Europe/Warsaw), not read from the implementation.

const conn = (patch: Partial<ChecklistConnection> & Pick<ChecklistConnection, "id">): ChecklistConnection => ({
  institutionName: "Bank Alfa",
  createdAt: "2026-01-05T10:00:00Z",
  status: "active",
  lastSuccessfulSyncAt: "2026-12-01T06:00:00Z",
  ...patch,
});
const complete = (connections: ChecklistConnection[], month: string) =>
  isBankDataComplete({ connections, month });
const msAfter = (iso: string, ms: number) => new Date(Date.parse(iso) + ms).toISOString();

// Hand-derived thresholds (end of month in Warsaw = local midnight starting the next month; +2 days):
//   2026-08: 1 Sep 00:00 CEST = 2026-08-31T22:00Z → 2026-09-02T22:00Z
//   2026-03: 1 Apr 00:00 CEST (DST began 29 Mar) = 2026-03-31T22:00Z → 2026-04-02T22:00Z
//            (the month began in CET; reading the offset at its start would give 23:00Z)
//   2026-10: 1 Nov 00:00 CET (DST ended 25 Oct) = 2026-10-31T23:00Z → 2026-11-02T23:00Z
//            (the month began in CEST; reading the offset at its start would give 22:00Z)
//   2026-12: 1 Jan 2027 00:00 CET = 2026-12-31T23:00Z → 2027-01-02T23:00Z
//   2026-02: 1 Mar 00:00 CET = 2026-02-28T23:00Z → 2026-03-02T23:00Z
// Within each 2-day window there is no clock change, so 48 real hours and 2 calendar days agree.
const THRESHOLDS: Record<string, string> = {
  "2026-08": "2026-09-02T22:00:00.000Z",
  "2026-03": "2026-04-02T22:00:00.000Z",
  "2026-10": "2026-11-02T23:00:00.000Z",
  "2026-12": "2027-01-02T23:00:00.000Z",
  "2026-02": "2026-03-02T23:00:00.000Z",
};

describe("AC31 — 'Dane z banków do {last day}'", () => {
  it("is ✗ when no bank connection exists", () => {
    expect(complete([], "2026-08")).toBe(false);
  });

  it("is ✓ with one active connection synced well after the end of the month plus 2 days", () => {
    expect(complete([conn({ id: "c1", lastSuccessfulSyncAt: "2026-09-10T05:00:00Z" })], "2026-08")).toBe(true);
  });

  it("is ✗ when one of two institutions is stale for the month", () => {
    const connections = [
      conn({ id: "a", institutionName: "Bank Alfa", lastSuccessfulSyncAt: "2026-09-10T05:00:00Z" }),
      conn({ id: "b", institutionName: "Bank Beta", lastSuccessfulSyncAt: "2026-09-01T05:00:00Z" }),
    ];
    expect(complete(connections, "2026-08")).toBe(false);
    // Order must not matter.
    expect(complete([...connections].reverse(), "2026-08")).toBe(false);
  });

  it("is ✓ when both institutions are fresh", () => {
    const connections = [
      conn({ id: "a", institutionName: "Bank Alfa", lastSuccessfulSyncAt: "2026-09-10T05:00:00Z" }),
      conn({ id: "b", institutionName: "Bank Beta", lastSuccessfulSyncAt: "2026-09-03T05:00:00Z" }),
    ];
    expect(complete(connections, "2026-08")).toBe(true);
  });

  it("ignores an older expired connection behind a newer active fresh one", () => {
    for (const oldStatus of ["expired", "rejected"] as const) {
      const connections = [
        conn({ id: "old", createdAt: "2026-02-01T10:00:00Z", status: oldStatus, lastSuccessfulSyncAt: "2026-05-01T05:00:00Z" }),
        conn({ id: "new", createdAt: "2026-05-02T10:00:00Z", status: "active", lastSuccessfulSyncAt: "2026-09-10T05:00:00Z" }),
      ];
      expect(complete(connections, "2026-08")).toBe(true);
      expect(complete([...connections].reverse(), "2026-08")).toBe(true);
    }
  });

  it("ignores an older never-synced active connection behind a newer fresh one", () => {
    const connections = [
      conn({ id: "old", createdAt: "2026-02-01T10:00:00Z", status: "active", lastSuccessfulSyncAt: null }),
      conn({ id: "new", createdAt: "2026-05-02T10:00:00Z", status: "active", lastSuccessfulSyncAt: "2026-09-10T05:00:00Z" }),
    ];
    expect(complete(connections, "2026-08")).toBe(true);
  });

  it("is ✗ when a newer expired connection hides an older active fresh one", () => {
    for (const newStatus of ["expired"] as const) {
      const connections = [
        conn({ id: "old", createdAt: "2026-02-01T10:00:00Z", status: "active", lastSuccessfulSyncAt: "2026-09-10T05:00:00Z" }),
        // Even its own last sync is past the threshold: the status alone makes it ✗.
        conn({ id: "new", createdAt: "2026-05-02T10:00:00Z", status: newStatus, lastSuccessfulSyncAt: "2026-09-09T05:00:00Z" }),
      ];
      expect(complete(connections, "2026-08")).toBe(false);
      expect(complete([...connections].reverse(), "2026-08")).toBe(false);
    }
  });

  it("is ✓ when a newer rejected renewal is ignored and the older active connection is fresh", () => {
    const connections = [
      conn({ id: "old", createdAt: "2026-02-01T10:00:00Z", status: "active", lastSuccessfulSyncAt: "2026-09-10T05:00:00Z" }),
      conn({ id: "new", createdAt: "2026-05-02T10:00:00Z", status: "rejected", lastSuccessfulSyncAt: null }),
    ];
    expect(complete(connections, "2026-08")).toBe(true);
    expect(complete([...connections].reverse(), "2026-08")).toBe(true);
  });

  it("is ✗ when the only connection is active but has never synced", () => {
    expect(complete([conn({ id: "c1", lastSuccessfulSyncAt: null })], "2026-08")).toBe(false);
  });

  it("is ✗ when the only connection is expired/rejected even with a fresh sync", () => {
    expect(complete([conn({ id: "c1", status: "expired", lastSuccessfulSyncAt: "2026-09-10T05:00:00Z" })], "2026-08")).toBe(false);
    expect(complete([conn({ id: "c1", status: "rejected", lastSuccessfulSyncAt: "2026-09-10T05:00:00Z" })], "2026-08")).toBe(false);
  });

  it("is ✗ for a sync inside the month itself or within the 2-day lag", () => {
    expect(complete([conn({ id: "c1", lastSuccessfulSyncAt: "2026-08-31T20:00:00Z" })], "2026-08")).toBe(false);
    expect(complete([conn({ id: "c1", lastSuccessfulSyncAt: "2026-09-02T12:00:00Z" })], "2026-08")).toBe(false);
  });

  describe.each(Object.entries(THRESHOLDS))("threshold for %s is %s, strictly later", (month, threshold) => {
    it("✗ exactly at the threshold", () => {
      expect(complete([conn({ id: "c1", lastSuccessfulSyncAt: threshold })], month)).toBe(false);
    });
    it("✓ 1 ms after the threshold", () => {
      expect(complete([conn({ id: "c1", lastSuccessfulSyncAt: msAfter(threshold, 1) })], month)).toBe(true);
    });
    it("✗ 1 ms before the threshold", () => {
      expect(complete([conn({ id: "c1", lastSuccessfulSyncAt: msAfter(threshold, -1) })], month)).toBe(false);
    });
    it("accepts a Date as well as a string", () => {
      expect(complete([conn({ id: "c1", lastSuccessfulSyncAt: new Date(threshold) })], month)).toBe(false);
      expect(complete([conn({ id: "c1", lastSuccessfulSyncAt: new Date(Date.parse(threshold) + 1) })], month)).toBe(true);
    });
  });

  it("end of March (DST began): an off-by-one-hour reading using CET would fail these", () => {
    // 2026-04-02T22:30Z = 3 Apr 00:30 CEST: later than the threshold.
    expect(complete([conn({ id: "c1", lastSuccessfulSyncAt: "2026-04-02T22:30:00Z" })], "2026-03")).toBe(true);
    // Same instants written with a +02:00 offset.
    expect(complete([conn({ id: "c1", lastSuccessfulSyncAt: "2026-04-03T00:00:00+02:00" })], "2026-03")).toBe(false);
    expect(complete([conn({ id: "c1", lastSuccessfulSyncAt: "2026-04-03T00:00:00.001+02:00" })], "2026-03")).toBe(true);
  });

  it("end of October (DST ended): an off-by-one-hour reading using CEST would fail these", () => {
    // 2026-11-02T22:30Z = 2 Nov 23:30 CET: not yet later than 3 Nov 00:00 CET.
    expect(complete([conn({ id: "c1", lastSuccessfulSyncAt: "2026-11-02T22:30:00Z" })], "2026-10")).toBe(false);
    expect(complete([conn({ id: "c1", lastSuccessfulSyncAt: "2026-11-03T00:00:00+01:00" })], "2026-10")).toBe(false);
    expect(complete([conn({ id: "c1", lastSuccessfulSyncAt: "2026-11-03T00:00:00.001+01:00" })], "2026-10")).toBe(true);
  });

  it("is per month: the same sync is ✓ for August and ✗ for September", () => {
    const connections = [conn({ id: "c1", lastSuccessfulSyncAt: "2026-09-10T05:00:00Z" })];
    expect(complete(connections, "2026-08")).toBe(true);
    expect(complete(connections, "2026-09")).toBe(false);
  });

  it("throws on an unparseable sync instant rather than guessing", () => {
    expect(() => complete([conn({ id: "c1", lastSuccessfulSyncAt: "not-a-date" })], "2026-08")).toThrow();
  });
});

describe("§4.7 month kind relative to now, in Europe/Warsaw", () => {
  const kind = (month: string, nowIso: string, closed = false) => monthKind({ month, now: new Date(nowIso), closed });

  it("current / past / future in the middle of a month", () => {
    const now = "2026-10-15T12:00:00Z";
    expect(kind("2026-10", now)).toBe("current");
    expect(kind("2026-09", now)).toBe("past-open");
    expect(kind("2026-09", now, true)).toBe("past-closed");
    expect(kind("2025-12", now)).toBe("past-open");
    expect(kind("2026-11", now)).toBe("future");
    expect(kind("2027-01", now)).toBe("future");
  });

  it("just after Warsaw midnight on the 1st, while UTC is still the previous month (summer, CEST)", () => {
    // 2026-09-30T22:30Z = 1 Oct 00:30 CEST.
    expect(kind("2026-10", "2026-09-30T22:30:00Z")).toBe("current");
    expect(kind("2026-09", "2026-09-30T22:30:00Z")).toBe("past-open");
    // Exactly Warsaw midnight: 2026-09-30T22:00Z.
    expect(kind("2026-10", "2026-09-30T22:00:00.000Z")).toBe("current");
    expect(kind("2026-09", "2026-09-30T22:00:00.000Z")).toBe("past-open");
    // 1 ms before Warsaw midnight: still September.
    expect(kind("2026-09", "2026-09-30T21:59:59.999Z")).toBe("current");
    expect(kind("2026-10", "2026-09-30T21:59:59.999Z")).toBe("future");
  });

  it("just after Warsaw midnight on the 1st in winter (CET), including a year turn", () => {
    // 2026-10-31T23:30Z = 1 Nov 00:30 CET.
    expect(kind("2026-11", "2026-10-31T23:30:00Z")).toBe("current");
    expect(kind("2026-10", "2026-10-31T23:30:00Z")).toBe("past-open");
    // 2026-10-31T22:30Z = 31 Oct 23:30 CET: still October (a CEST reading would say November).
    expect(kind("2026-10", "2026-10-31T22:30:00Z")).toBe("current");
    // 2026-12-31T23:15Z = 1 Jan 2027 00:15 CET.
    expect(kind("2027-01", "2026-12-31T23:15:00Z")).toBe("current");
    expect(kind("2026-12", "2026-12-31T23:15:00Z")).toBe("past-open");
    expect(kind("2026-12", "2026-12-31T23:15:00Z", true)).toBe("past-closed");
  });

  it("'closed' never turns the current or a future month into a closed past month", () => {
    expect(kind("2026-10", "2026-10-15T12:00:00Z", true)).toBe("current");
    expect(kind("2026-11", "2026-10-15T12:00:00Z", true)).toBe("future");
  });

  it("rejects something that is not a month key", () => {
    expect(() => kind("2026-13", "2026-10-15T12:00:00Z")).toThrow();
    expect(() => kind("2026-1", "2026-10-15T12:00:00Z")).toThrow();
    expect(() => kind("", "2026-10-15T12:00:00Z")).toThrow();
  });
});

const ALL_OK: ChecklistItem[] = [
  { key: "bank-data", complete: true },
  { key: "uncategorised", complete: true },
];

describe("AC35 — the current month, a future month and an already closed month can never be closed", () => {
  it.each<MonthKind>(["current", "future", "past-closed"])("%s: mayClose is false even with every item ✓", (k) => {
    expect(closingEligibility({ kind: k, items: ALL_OK }).mayClose).toBe(false);
  });

  it.each<MonthKind>(["current", "future", "past-closed"])("%s: mayClose is false with items ✗ too", (k) => {
    expect(
      closingEligibility({
        kind: k,
        items: [
          { key: "bank-data", complete: false },
          { key: "uncategorised", complete: false },
        ],
      }).mayClose,
    ).toBe(false);
  });

  it("end to end: the current month at 00:30 Warsaw on the 1st may not be closed, the one before may", () => {
    const now = new Date("2026-09-30T22:30:00Z");
    const items = checklistItems({ bankDataComplete: true, uncategorisedCount: 0 });
    const oct = closingEligibility({ kind: monthKind({ month: "2026-10", now, closed: false }), items });
    const sep = closingEligibility({ kind: monthKind({ month: "2026-09", now, closed: false }), items });
    expect(oct.mayClose).toBe(false);
    expect(sep.mayClose).toBe(true);
  });
});

describe("AC33/AC34 — closing a past, open month", () => {
  it("AC33: every item ✓ closes at once, with nothing missing", () => {
    expect(closingEligibility({ kind: "past-open", items: ALL_OK })).toEqual({ mayClose: true, closeAtOnce: true, missing: [] });
  });

  it("AC34: bank data ✗ asks for confirmation listing it", () => {
    const r = closingEligibility({
      kind: "past-open",
      items: checklistItems({ bankDataComplete: false, uncategorisedCount: 0 }),
    });
    expect(r).toEqual({ mayClose: true, closeAtOnce: false, missing: ["bank-data"] });
  });

  it("AC34: uncategorised ✗ asks for confirmation listing it", () => {
    const r = closingEligibility({
      kind: "past-open",
      items: checklistItems({ bankDataComplete: true, uncategorisedCount: 3 }),
    });
    expect(r).toEqual({ mayClose: true, closeAtOnce: false, missing: ["uncategorised"] });
  });

  it("AC34: both ✗ lists both, and nothing that is ✓", () => {
    const r = closingEligibility({
      kind: "past-open",
      items: checklistItems({ bankDataComplete: false, uncategorisedCount: 1 }),
    });
    expect(r.mayClose).toBe(true);
    if (!r.mayClose) return;
    expect(r.closeAtOnce).toBe(false);
    expect([...r.missing].sort()).toEqual(["bank-data", "uncategorised"]);
  });

  it("checklistItems carries both items with the right completeness", () => {
    const items = checklistItems({ bankDataComplete: true, uncategorisedCount: 2 });
    expect(items.find((i) => i.key === "bank-data")?.complete).toBe(true);
    expect(items.find((i) => i.key === "uncategorised")?.complete).toBe(false);
    expect(items).toHaveLength(2);
  });

  it("§8: a month with no transactions still shows the checklist, and N = 0 is ✓", () => {
    const items = checklistItems({ bankDataComplete: false, uncategorisedCount: 0 });
    expect(items.map((i) => i.key).sort()).toEqual(["bank-data", "uncategorised"]);
    expect(items.find((i) => i.key === "uncategorised")?.complete).toBe(true);
  });
});

describe("§4.7 — the '{N} transakcji bez kategorii' item", () => {
  it("is ✓ only when N = 0", () => {
    expect(isUncategorisedComplete(0)).toBe(true);
    expect(isUncategorisedComplete(1)).toBe(false);
    expect(isUncategorisedComplete(250)).toBe(false);
  });

  it.each([-1, -0.5, 0.5, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])("throws on %s", (n) => {
    expect(() => isUncategorisedComplete(n)).toThrow();
  });

  it("checklistItems throws on a negative or non-integer count instead of passing it through", () => {
    expect(() => checklistItems({ bankDataComplete: true, uncategorisedCount: -1 })).toThrow();
    expect(() => checklistItems({ bankDataComplete: true, uncategorisedCount: 2.5 })).toThrow();
  });
});
