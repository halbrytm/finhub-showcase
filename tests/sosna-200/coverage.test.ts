import { describe, expect, it } from "vitest";
import { isUploadedAccountCovered } from "../../supabase/functions/_shared/sosna/uploads.ts";
import { buildChecklist } from "@/lib/miesiac/view";

// #200 (/pm-cpo 2026-10-29, code review M1), light tier: /cto's tests from the brief's T1 and T3. An uploaded account
// is covered for month M when its newest booking reaches M's last day or its latest upload's Warsaw day is after it.

describe("T1/T3: the coverage rule", () => {
  const end = "2026-10-31";
  it("a booking on the last day covers the month without any upload time", () => {
    expect(isUploadedAccountCovered({ dataThrough: "2026-10-31" }, end)).toBe(true);
  });
  it("an account with no booking after the 20th is covered once a file arrives after the month (Warsaw)", () => {
    expect(isUploadedAccountCovered({ dataThrough: "2026-10-20", lastUploadedAt: "2026-10-31T23:30:00Z" }, end)).toBe(true);
    expect(isUploadedAccountCovered({ dataThrough: "2026-10-20", lastUploadedAt: "2026-10-31T22:30:00Z" }, end)).toBe(false);
    expect(isUploadedAccountCovered({ dataThrough: "2026-10-20", lastUploadedAt: "2026-10-15T10:00:00Z" }, end)).toBe(false);
  });
  it("no or an unreadable upload time leaves only the booking day", () => {
    expect(isUploadedAccountCovered({ dataThrough: "2026-10-20", lastUploadedAt: null }, end)).toBe(false);
    expect(isUploadedAccountCovered({ dataThrough: "2026-10-20", lastUploadedAt: "not a time" }, end)).toBe(false);
  });
  it("summer time: 2026-07-31T22:30Z is already 1 August in Warsaw", () => {
    expect(isUploadedAccountCovered({ dataThrough: "2026-07-10", lastUploadedAt: "2026-07-31T22:30:00Z" }, "2026-07-31")).toBe(true);
    expect(isUploadedAccountCovered({ dataThrough: "2026-07-10", lastUploadedAt: "2026-07-31T21:30:00Z" }, "2026-07-31")).toBe(false);
  });
});

describe("T1: Miesiąc's checklist ticks the item by the rule, title and note unchanged", () => {
  const base = { connections: [], uncategorisedCount: 0, pendingHoldCount: 0, manualItems: [], month: "2026-10",
    now: new Date("2026-11-03T10:00:00Z") };
  const item = (lastUploadedAt: string) => buildChecklist({ ...base,
    uploadedAccounts: [{ name: "Sosna A", dataThrough: "2026-10-18", lastUploadedAt }] } as never)
    .find((entry) => entry.key === "upload-data")!;
  it("an upload after October ticks October; one inside October does not", () => {
    expect(item("2026-11-02T08:00:00Z").complete).toBe(true);
    const open = item("2026-10-25T08:00:00Z");
    expect(open.complete).toBe(false);
    expect(open.title).toBe("Sosna A: dane do 18.10");
    expect(open.note).toBe("wgraj plik za październik");
  });
});
