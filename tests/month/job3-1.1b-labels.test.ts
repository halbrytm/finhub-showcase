import { describe, expect, it } from "vitest";
import { bankDataNote, syncMoment } from "../../supabase/functions/_shared/month/labels.ts";
import type { ChecklistConnection } from "../../supabase/functions/_shared/month/checklist.ts";

describe("job 2 §4.1 / job 3 §4: no leading zero in shared syncMoment", () => {
  const now = new Date("2026-10-02T12:00:00+02:00");
  it("renders today, yesterday and an older Warsaw date without leading zero", () => {
    expect(syncMoment(Date.parse("2026-10-02T07:00:00+02:00"), now)).toBe("dziś 7:00");
    expect(syncMoment(Date.parse("2026-10-01T07:05:00+02:00"), now)).toBe("wczoraj 7:05");
    expect(syncMoment(Date.parse("2026-09-28T07:00:00+02:00"), now)).toBe("28.09 7:00");
    expect(syncMoment(Date.parse("2026-10-02T13:05:00+02:00"), now)).toBe("dziś 13:05");
  });
  it("the month checklist note ignores a newer rejected renewal too", () => {
    const rows: ChecklistConnection[] = [
      { id: "old", institutionName: "Bank Aria", createdAt: "2026-02-01T00:00:00Z", status: "active", lastSuccessfulSyncAt: "2026-10-02T07:00:00+02:00" },
      { id: "rejected", institutionName: "Bank Aria", createdAt: "2026-10-01T00:00:00Z", status: "rejected", lastSuccessfulSyncAt: null },
    ];
    expect(bankDataNote({ connections: rows, month: "2026-08", now })).toBe("zsynchronizowano dziś 7:00");
    expect(bankDataNote({ connections: [...rows].reverse(), month: "2026-08", now })).toBe("zsynchronizowano dziś 7:00");
  });
});
