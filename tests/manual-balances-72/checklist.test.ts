// #72 (light tier): tests written by /cto from `.ai/specs/2026-10-03-manual-balances.md` AC19.
import { describe, expect, it } from "vitest";
import { buildChecklist } from "@/lib/miesiac/view";

const base = { connections: [], uncategorisedCount: 0, pendingHoldCount: 0, month: "2026-09", now: new Date("2026-10-04T10:00:00Z") };
const stale = (items: { name: string; latestAsOf: string | null }[]) =>
  buildChecklist({ ...base, manualItems: items }).find((item) => item.key === "manual-stale");

describe("AC19: Stany ręczne nieaktualne on a past month's checklist", () => {
  it("counts items with no entry on or after the month's last day, and items with none, naming them in order", () => {
    const item = stale([
      { name: "B pierwsza", latestAsOf: null },
      { name: "A druga", latestAsOf: "2026-09-29" },
      { name: "C aktualna", latestAsOf: "2026-09-30" },
      { name: "D nowsza", latestAsOf: "2026-10-02" },
    ]);
    expect(item?.title).toBe("Stany ręczne nieaktualne: 2");
    expect(item?.complete).toBe(false);
    expect(item?.note).toBe("B pierwsza, A druga");
  });

  it("is ticked at zero, with nothing to add", () => {
    const item = stale([{ name: "X", latestAsOf: "2026-09-30" }]);
    expect(item?.complete).toBe(true);
    expect(item?.title).toBe("Stany ręczne nieaktualne: 0");
    expect(item?.note).toBeNull();
  });

  it("uses the month's own last day (February, a 30-day month)", () => {
    expect(buildChecklist({ ...base, month: "2026-02", manualItems: [{ name: "X", latestAsOf: "2026-02-28" }] })
      .find((i) => i.key === "manual-stale")?.complete).toBe(true);
    expect(buildChecklist({ ...base, month: "2026-04", manualItems: [{ name: "X", latestAsOf: "2026-04-29" }] })
      .find((i) => i.key === "manual-stale")?.complete).toBe(false);
  });

  it("with no active items it is ticked", () => {
    expect(stale([])?.complete).toBe(true);
  });
});
