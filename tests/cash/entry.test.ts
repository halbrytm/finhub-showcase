import { describe, expect, it } from "vitest";
import { parseAmountMinor, parseCashEntry } from "../../supabase/functions/_shared/cash/entry.ts";

const categoryId = "11111111-1111-4111-8111-111111111111";
const valid = { amount: "48,00", direction: "DBIT", date: "2026-09-30", categoryId, note: "Invented market" };

describe("cash entry contract (§4.6, AC30)", () => {
  it.each([
    ["48,00", 4800], ["48", 4800], ["48,5", 4850], ["0,01", 1],
  ])("accepts %s as exact integer grosze", (typed, minor) => {
    expect(parseAmountMinor(typed)).toEqual({ ok: true, minor });
  });

  it.each(["", "0", "0,00", "48,001", "-48", "48abc"])("refuses invalid amount %j and names Kwota", (typed) => {
    const result = parseAmountMinor(typed);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toMatch(/Kwota/);
  });

  it.each([
    [{ amount: "" }, "amount", /Kwota/],
    [{ amount: "0" }, "amount", /Kwota/],
    [{ categoryId: "" }, "category", /Kategoria/],
    [{ date: "2026-10-01" }, "date", /Data/],
    [{ note: "x".repeat(81) }, "note", /Opis/],
  ] as const)("refuses %j with field %s identified", (patch, field, label) => {
    const result = parseCashEntry({ ...valid, ...patch }, "2026-09-30");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors[field]).toMatch(label);
  });

  it("accepts today, an earlier day, and an 80-character description", () => {
    for (const date of ["2026-09-30", "2026-01-01"]) {
      expect(parseCashEntry({ ...valid, date, note: "x".repeat(80) }, "2026-09-30").ok).toBe(true);
    }
  });
});
