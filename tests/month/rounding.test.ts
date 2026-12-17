import { describe, expect, it } from "vitest";
import {
  computeMonthSummary,
  type MonthRow,
} from "../../supabase/functions/_shared/month/summary.ts";

// Invented amounts only. Percent expectations come from §6.5's whole-percent rounding.
const row = (categoryId: string, amountMinor: number, direction: "DBIT" | "CRDT" = "DBIT"): MonthRow => ({
  categoryId, amountMinor, direction, currency: "PLN", categoryIsOwnTransfer: false,
  excludedFromTotals: false, colorGroup: "invented-group",
});

function summary(rows: MonthRow[], previousRows: MonthRow[] = []) {
  const result = computeMonthSummary({ rows, previousRows, currency: "PLN", categoryName: id => id });
  if (result.kind === "mixed-currencies") throw new Error("Unexpected mixed currency in PLN fixture");
  return result;
}

describe("AC32 / §6.5 exact whole-percent rounding boundaries", () => {
  it("handles a zero part, a whole part, and a change greater than the previous whole", () => {
    const unchanged = summary([row("a", 100)], [row("a", 100)]);
    expect(unchanged.expenses.lines[0]?.sharePercent).toBe(100);
    expect(unchanged.expenses.lines[0]?.changePercent).toBe(0);
    expect(unchanged.expenses.changePercent).toBe(0);

    const doubled = summary([row("a", 200)], [row("a", 100)]);
    expect(doubled.expenses.lines[0]?.changeMinor).toBe(100);
    expect(doubled.expenses.lines[0]?.changePercent).toBe(100);

    const moreThanDoubled = summary([row("a", 100)], [row("a", 40)]);
    expect(moreThanDoubled.expenses.lines[0]?.changeMinor).toBe(60);
    expect(moreThanDoubled.expenses.lines[0]?.changePercent).toBe(150);
    expect(moreThanDoubled.expenses.changePercent).toBe(150);
  });

  it("rounds exact halves away from zero for shares and signed changes, without negative zero", () => {
    const halves = summary([row("a", 1), row("b", 7)]);
    expect(halves.expenses.lines.find(line => line.categoryId === "a")?.sharePercent).toBe(13);
    expect(halves.expenses.lines.find(line => line.categoryId === "b")?.sharePercent).toBe(88);

    const increase = summary([row("a", 9)], [row("a", 8)]);
    const decrease = summary([row("a", 7)], [row("a", 8)]);
    expect(increase.expenses.lines[0]?.changePercent).toBe(13);
    expect(decrease.expenses.lines[0]?.changePercent).toBe(-13);
    expect(decrease.expenses.changePercent).toBe(-13);

    const tinyDecrease = summary([row("a", 999)], [row("a", 1000)]);
    expect(tinyDecrease.expenses.lines[0]?.changePercent).toBe(0);
    expect(Object.is(tinyDecrease.expenses.lines[0]?.changePercent, -0)).toBe(false);
    expect(Object.is(tinyDecrease.expenses.changePercent, -0)).toBe(false);
  });

  it("uses exact arithmetic up to Number.MAX_SAFE_INTEGER, including just below and at a half", () => {
    const whole = Number.MAX_SAFE_INTEGER;
    const part = (whole - 7) / 8;
    expect(part * 8).toBe(whole - 7); // strictly below 12.5%
    const justBelow = summary([row("a", part), row("b", whole - part)]);
    expect(justBelow.expenses.totalMinor).toBe(-whole);
    expect(justBelow.expenses.lines.find(line => line.categoryId === "a")?.sharePercent).toBe(12);
    expect(justBelow.expenses.lines.find(line => line.categoryId === "b")?.sharePercent).toBe(88);

    const exactWhole = whole - 7; // divisible by eight
    const exactHalf = summary([row("a", exactWhole / 8), row("b", exactWhole - exactWhole / 8)]);
    expect(exactHalf.expenses.lines.find(line => line.categoryId === "a")?.sharePercent).toBe(13);
    expect(summary([row("income", whole, "CRDT")]).income.lines[0]?.sharePercent).toBe(100);
    expect(summary([row("expense", whole)]).expenses.lines[0]?.sharePercent).toBe(100);

    // (MAX_SAFE_INTEGER − 101) / 101 × 100 rounds to this still-safe whole percent.
    const hugeChange = summary([row("expense", whole)], [row("expense", 101)]);
    expect(hugeChange.expenses.lines[0]?.changePercent).toBe(8_918_019_064_099_891);
  });
});
