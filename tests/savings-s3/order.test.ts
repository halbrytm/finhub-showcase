/**
 * #162 Savings S3, spec .ai/specs/2026-10-24-savings-detail.md AC2a (light tier: /cto's tests).
 * The list orders positions by month-end balance in the shown month, largest first, in both modes; positions
 * without data that month last; ties by the colour order. The chart's stack order (`view.positions`) is untouched.
 * Invented positions only.
 */
import { describe, expect, it } from "vitest";
import { buildSavings, type SavingsView } from "../../supabase/functions/_shared/savings/series.ts";
import type { ManualItemInput } from "../../supabase/functions/_shared/savings/types.ts";
import { listOrder, positionRows } from "../../supabase/functions/_shared/savings/screen.ts";

const MONTHS = [
  "2025-11", "2025-12", "2026-01", "2026-02", "2026-03", "2026-04",
  "2026-05", "2026-06", "2026-07", "2026-08", "2026-09", "2026-10",
];
const NONE = new Set<string>();

function item(id: string, name: string, position: number, createdAt: string, entries: [string, number][]): ManualItemInput {
  return {
    id, name, itemGroup: "oszczednosci", position, createdAt, archivedAt: null,
    entries: entries.map(([asOf, amountMinor]) => ({ asOf, amountMinor })),
  };
}

/** A: 10 000 zł all year, falls to 1 000 zł in October. B: 5 000 zł all year. C: only from October, 3 000 zł.
 * D: 5 000 zł all year, created after B (a tie with B, later in the colour order). Display order A, B, C, D. */
function view(): SavingsView {
  const manualItems = [
    item("aaaaaaaa-0000-4000-8000-000000000001", "Invented A", 1, "2025-01-01T00:00:00Z", [["2025-10-31", 1_000_000], ["2026-10-02", 100_000]]),
    item("aaaaaaaa-0000-4000-8000-000000000002", "Invented B", 2, "2025-02-01T00:00:00Z", [["2025-10-31", 500_000]]),
    item("aaaaaaaa-0000-4000-8000-000000000003", "Invented C", 3, "2025-03-01T00:00:00Z", [["2026-10-05", 300_000]]),
    item("aaaaaaaa-0000-4000-8000-000000000004", "Invented D", 4, "2025-04-01T00:00:00Z", [["2025-10-31", 500_000]]),
  ];
  return buildSavings({
    today: "2026-10-25", months: MONTHS, rowsFrom: "2025-01-01", manualItems, statementAccounts: [],
    interestCategoryIds: new Set(),
  });
}

const names = (v: SavingsView, shown: string) => listOrder(v, shown).map((s) => s.position.name);

describe("AC2a — largest first in the shown month", () => {
  it("today: B and D (5 000, tie by colour order: B first), C (3 000), A (1 000)", () => {
    expect(names(view(), "2026-10")).toEqual(["Invented B", "Invented D", "Invented C", "Invented A"]);
  });

  it("September: A (10 000), B, D, and C — no data that month — last", () => {
    expect(names(view(), "2026-09")).toEqual(["Invented A", "Invented B", "Invented D", "Invented C"]);
  });

  it("the list's rows follow the same order, and the mode never reorders them", () => {
    const v = view();
    const rows = (mode: "stan" | "zmiana", selected: string | null) => positionRows(v, mode, selected, NONE).map((r) => r.name);
    expect(rows("stan", null)).toEqual(["Invented B", "Invented D", "Invented C", "Invented A"]);
    expect(rows("zmiana", null)).toEqual(rows("stan", null));
    expect(rows("stan", "2026-09")).toEqual(["Invented A", "Invented B", "Invented D", "Invented C"]);
    expect(rows("zmiana", "2026-09")).toEqual(rows("stan", "2026-09"));
  });

  it("never reorders view.positions, which the chart stacks", () => {
    const v = view();
    const before = v.positions.map((s) => s.position.name);
    listOrder(v, "2026-10");
    positionRows(v, "stan", "2026-09", NONE);
    expect(v.positions.map((s) => s.position.name)).toEqual(before);
    expect(before).toEqual(["Invented A", "Invented B", "Invented C", "Invented D"]);
  });
});

describe("§4.2 (f1e0593) — the chart stacks in today's list order, the same in every bar", () => {
  it("bottom to top: B, D (tie by colour), C, A — in October and in September alike", async () => {
    const { savingsChart } = await import("../../supabase/functions/_shared/savings/screen.ts");
    const v = view();
    const chart = savingsChart(v, "stan", 100);
    const keyOf = (name: string) => v.positions.find((s) => s.position.name === name)!.position.key;
    const expected = ["Invented B", "Invented D", "Invented C", "Invented A"].map(keyOf);
    for (const month of ["2026-10", "2026-09"]) {
      const bar = chart.bars.find((b) => b.month === month)!;
      expect(bar.segments.map((segment) => segment.id.slice(month.length + 1))).toEqual(expected);
    }
    // September: C has no data, so its segment is empty but keeps its place; the order never changes per bar.
    const sep = chart.bars.find((b) => b.month === "2026-09")!;
    expect(sep.segments[0]!.from).toBe(0);
  });
});
