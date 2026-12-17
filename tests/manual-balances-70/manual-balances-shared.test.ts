import { describe, expect, it } from "vitest";
import { lastDayOfPreviousMonth } from "../../supabase/functions/_shared/calendar.ts";
import { parseAmountMinor, parseCashEntry } from "../../supabase/functions/_shared/cash/entry.ts";
import { isUpToDate, parseItemName, parseManualNote } from "../../supabase/functions/_shared/manual/balances.ts";

describe("AC8 and AC9 — exact grosze and zero only for manual balances", () => {
  it("reads comma, dot, spaces and zero into exact integer minor units", () => {
    for (const [input, minor] of [["1 234,56", 123456], ["1 234.05", 123405], ["0", 0], ["0,00", 0], ["999 999 999 999,99", 99999999999999]] as const) {
      expect(parseAmountMinor(input, true)).toEqual({ ok: true, minor });
    }
    expect(parseAmountMinor("-1,00", true).ok).toBe(false);
    expect(parseAmountMinor("1,234", true).ok).toBe(false);
    expect(parseAmountMinor("", true).ok).toBe(false);
    expect(parseAmountMinor("1234567890123456,00", true).ok).toBe(false);
  });

  it("every old cash parsing route keeps refusing zero", () => {
    expect(parseAmountMinor("0").ok).toBe(false);
    expect(parseAmountMinor("0,00").ok).toBe(false);
    const base = { amount: "0", direction: "DBIT", date: "2026-01-31", categoryId: "00000000-0000-4000-8000-000000000001", note: "" };
    expect(parseCashEntry(base, "2026-02-01")).toMatchObject({ ok: false, errors: { amount: expect.any(String) } });
  });
});

describe("_shared — calendar, names, notes, staleness", () => {
  it("uses Warsaw's month at year, leap-year and UTC-midnight edges", () => {
    expect(lastDayOfPreviousMonth(new Date("2026-01-01T00:00:00Z"))).toBe("2025-12-31");
    expect(lastDayOfPreviousMonth(new Date("2024-03-01T00:00:00Z"))).toBe("2024-02-29");
    expect(lastDayOfPreviousMonth(new Date("2026-09-30T21:59:59Z"))).toBe("2026-08-31");
    expect(lastDayOfPreviousMonth(new Date("2026-09-30T22:00:00Z"))).toBe("2026-09-30");
  });
  it("an entry is up to date exactly on or after the required day", () => {
    expect(isUpToDate(null, "2026-09-30")).toBe(false);
    expect(isUpToDate("2026-09-29", "2026-09-30")).toBe(false);
    expect(isUpToDate("2026-09-30", "2026-09-30")).toBe(true);
    expect(isUpToDate("2026-10-01", "2026-09-30")).toBe(true);
  });
  it("trims and validates Polish-length names and notes", () => {
    expect(parseItemName("  Łódź  ")).toEqual({ ok: true, name: "Łódź" });
    expect(parseItemName(" ").ok).toBe(false);
    expect(parseItemName("Ż".repeat(40)).ok).toBe(true);
    expect(parseItemName("Ż".repeat(41)).ok).toBe(false);
    expect(parseManualNote("  ")).toEqual({ ok: true, note: null });
    expect(parseManualNote("ą".repeat(80)).ok).toBe(true);
    expect(parseManualNote("ą".repeat(81)).ok).toBe(false);
  });
});
