import { describe, expect, test } from "vitest";
import { parseBalanceForm, parseItemForm } from "../../src/lib/manual/form.ts";

const today = "2026-10-04";
const base = { name: "Wymyślone konto", group: "konta", amount: "1 234,56", date: "2026-09-30", note: "" };

describe("manual balances #71: untrusted form input", () => {
  test("AC3: empty and 41-character names are refused with Polish field reasons", () => {
    for (const name of ["", "   ", "X".repeat(41)]) {
      const result = parseItemForm({ ...base, name }, today);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.errors.name).toMatch(/Nazwa/);
    }
    expect(parseItemForm({ ...base, name: "X".repeat(40) }, today).ok).toBe(true);
  });

  test("forged group, negative and 16-digit amounts, future date are refused, while spaced grosze are exact", () => {
    const exact = parseItemForm(base, today);
    expect(exact.ok).toBe(true);
    if (exact.ok) expect(exact.balance.amountMinor).toBe(123456);
    const group = parseItemForm({ ...base, group: "foreign" }, today);
    expect(group.ok).toBe(false);
    if (!group.ok) expect(group.errors.group).toMatch(/Grupa/);
    for (const amount of ["-1,00", "1000000000000000"]) {
      const result = parseBalanceForm({ ...base, amount }, today);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.errors.amount).toMatch(/Kwota/);
    }
    const future = parseBalanceForm({ ...base, date: "2026-10-05" }, today);
    expect(future.ok).toBe(false);
    if (!future.ok) expect(future.errors.date).toMatch(/Data/);
  });
});
