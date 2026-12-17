/** #163 independent verifier: spec §4.2–4.3, §7–8 and AC12a–d. Invented data, no I/O. */
import { describe, expect, it } from "vitest";
import { buildSavings } from "../../supabase/functions/_shared/savings/series.ts";
import type { ManualItemInput, StatementAccountInput } from "../../supabase/functions/_shared/savings/types.ts";
import { canPan, savingsHistoryMonths, shiftWindowEnd, windowMonths, yearBoundary } from "../../supabase/functions/_shared/savings/window.ts";
import { chartAction, chartTitle, interestSection, listTitle, monthRows, parseWindowEnd, positionChart, positionNumbers, savingsChart, savingsHeader, savingsNumbers, savingsQuery } from "../../supabase/functions/_shared/savings/screen.ts";
import { monthsBackBucket } from "../../supabase/functions/_shared/usage/buckets.ts";

const flat = (s: string) => s.replace(/\u00a0/g, " ");
const months = Array.from({ length: 34 }, (_, i) => `${2024 + Math.floor(i / 12)}-${String(i % 12 + 1).padStart(2, "0")}`);
function item(entries: [string, number][], extra: Partial<ManualItemInput> = {}): ManualItemInput {
  return { id: "invented-bonds", name: "Invented bonds", itemGroup: "oszczednosci", createdAt: "2024-01-01T00:00:00Z", position: 1, archivedAt: null, entries: entries.map(([asOf, amountMinor]) => ({ asOf, amountMinor })), ...extra };
}
function account(extra: Partial<StatementAccountInput> = {}): StatementAccountInput {
  return { id: "invented-statement", name: "Invented statement", oldestBookingDate: "2025-02-01", uploads: [{ id: "invented-upload", balanceAsOf: "2026-10-25", balanceMinor: 50000, uploadedAt: "2026-10-25T12:00:00Z" }], rows: [], ...extra };
}
function view(manualItems = [item(months.map((m, i) => [`${m}-01`, 100000 + 10000 * i]))]) {
  return buildSavings({ today: "2026-10-25", months, rowsFrom: "2024-01-01", manualItems, statementAccounts: [], interestCategoryIds: new Set() });
}

describe("S4 §7/§8: history bounds from positions with data, never fewer than 12", () => {
  it("uses the oldest manual or uploaded position, not the last twelve months", () => {
    expect(savingsHistoryMonths("2026-10-25", [item([["2024-01-18", 123]])], [account()])).toEqual(months);
    expect(savingsHistoryMonths("2026-10-25", [], [account({ oldestBookingDate: "2024-01-31" })])).toEqual(months);
  });
  it("an account without an upload cannot extend the history", () => {
    const history = savingsHistoryMonths("2026-10-25", [item([["2026-10-01", 123]])], [account({ uploads: [], oldestBookingDate: "1999-01-01" })]);
    expect(history).toHaveLength(12);
    expect(history[0]).toBe("2025-11");
  });
  it("non-savings entries and entries in an archive month cannot extend history", () => {
    const history = savingsHistoryMonths("2026-10-25", [
      item([["1999-01-01", 100]], { itemGroup: "konta" }),
      item([["2000-01-01", 100]], { archivedAt: "1999-12-31T23:30:00Z" }),
    ], []);
    expect(history).toHaveLength(12);
  });
  it.each([0, 1, 11, 12])("%i months of history: twelve bars and no pan", (n) => {
    const entries: [string, number][] = n ? [[`${months[34 - n]}-01`, 100]] : [];
    const h = savingsHistoryMonths("2026-10-25", [item(entries)], []);
    expect(h).toHaveLength(12);
    expect(canPan(h)).toBe(false);
    expect(shiftWindowEnd(h, null, -100)).toBe("2026-10");
    expect(windowMonths(h)).toHaveLength(12);
  });
  it("thirteen months allow exactly one month's pan; future-only data do not extend history", () => {
    const h = savingsHistoryMonths("2026-10-25", [item([["2025-10-01", 100]])], []);
    expect(shiftWindowEnd(h, null, -100)).toBe("2026-09");
    expect(windowMonths(h, "2026-09")[0]).toBe("2025-10");
    expect(savingsHistoryMonths("2026-10-25", [item([["2030-01-01", 100]])], [])).toHaveLength(12);
  });
});

describe("S4 AC12a/b/d: whole-month windows and the year boundary", () => {
  it("pans six back to frame O2e's May 2025 – April 2026 without changing the history", () => {
    const original = [...months];
    expect(shiftWindowEnd(months, null, -6)).toBe("2026-04");
    expect(windowMonths(months, "2026-04")).toEqual(months.slice(16, 28));
    expect(chartTitle(months, "2026-04")).toBe("MAJ 2025 – KWI 2026");
    expect(chartAction(months, "2026-04", null)).toEqual({ kind: "today", text: "dziś ›" });
    expect(months).toEqual(original);
  });
  it("clamps at today and the oldest data, never reducing a window below twelve", () => {
    expect(shiftWindowEnd(months, null, -999)).toBe("2024-12");
    expect(windowMonths(months, "2024-12")).toEqual(months.slice(0, 12));
    expect(shiftWindowEnd(months, "2024-12", 999)).toBe("2026-10");
    expect(() => shiftWindowEnd(months, null, -1.5)).toThrow();
  });
  it("selection takes precedence over the panned-window action", () => {
    expect(chartAction(months, "2026-04", "2025-10")).toEqual({ kind: "clear", text: "pokaż dziś ×" });
    expect(chartTitle(months, null)).toBe("OSTATNIE 12 MIESIĘCY");
    expect(chartAction(months, null, null).text).toBe("dotknij miesiąc");
  });
  it("AC17: serialises mode, selection and window independently; rejects invalid window addresses", () => {
    expect(savingsQuery("zmiana", "2025-10", "2026-04")).toBe("?tryb=zmiana&wybrany=2025-10&okno=2026-04");
    expect(parseWindowEnd("2026-04", months)).toBe("2026-04");
    for (const bad of [null, "2026-10", "2026-11", "2024-11", "2025-13", "<script>"]) expect(parseWindowEnd(bad, months)).toBeNull();
  });
  it("marks only an actual December followed by January, including a two-bar edge", () => {
    expect(yearBoundary(windowMonths(months, "2026-04"))).toEqual({ index: 8, before: "2025", after: "2026" });
    expect(yearBoundary(["2025-12", "2026-01"])).toEqual({ index: 1, before: "2025", after: "2026" });
    expect(yearBoundary(windowMonths(months, "2025-12"))).toBeNull();
    expect(yearBoundary(["2025-11", "2026-01"])).toBeNull();
  });
});

describe("S4 AC12c: only visible bars set the scale, both screens and modes", () => {
  it.each(["stan", "zmiana"] as const)("%s ignores arbitrarily large off-window balances/changes", (mode) => {
    const ordinary = view();
    const extreme = view([item(months.map((m, i) => [`${m}-01`, i >= 24 ? 900000000 + i * 100000000 : 100000 + 10000 * i]))]);
    const a = savingsChart(ordinary, mode, 120, "2025-12");
    const b = savingsChart(extreme, mode, 120, "2025-12");
    expect(a.bars.map((bar) => bar.month)).toEqual(months.slice(12, 24));
    expect(b.bars).toEqual(a.bars);
    expect(b.scale).toEqual(a.scale);
    // Independent range: all twelve balances <= 3300 zł, or +100 zł changes.
    expect(b.scale.top).toBe(mode === "stan" ? 330000 : 10000);
    expect(positionChart(extreme.positions[0]!, mode, 100, "2025-12").scale).toEqual(positionChart(ordinary.positions[0]!, mode, 100, "2025-12").scale);
    expect(savingsChart(extreme, mode, 120).scale.top).toBeGreaterThan(b.scale.top * 100);
  });
});

describe("S4 §4.2 year labels, rolling twelve-month change, whole detail history", () => {
  it("names an older year's month in the header, list, numbers, interest and month rows", () => {
    const v = { ...view(), hasStatementAccounts: true };
    expect(flat(savingsHeader(v, "stan", "2025-10").description)).toBe("na koniec października 2025 · w miesiącu");
    expect(listTitle(v, "stan", "2025-10")).toBe("POZYCJE · NA KONIEC PAŹDZIERNIKA 2025");
    expect(listTitle(v, "zmiana", "2025-10")).toBe("POZYCJE · ZMIANA W PAŹDZIERNIKU 2025");
    expect(flat(savingsNumbers(v, "stan", "2025-10")[0].text)).toBe("W październiku 2025 +100 zł");
    expect(interestSection(v, "2025-10")!.rows[0]!.label).toBe("W październiku 2025");
    expect(monthRows(v.positions[0]!).rows.find((r) => r.month === "2025-10")!.title).toBe("Październik 2025");
    expect(flat(positionNumbers(v.positions[0]!, "zmiana", "2025-10")![0].text)).toBe("W październiku 2025 +100 zł");
    expect(listTitle(v, "stan", "2026-04")).not.toContain("2026");
  });
  it("Stan uses twelve changes ENDING at the shown month, not the panned window or today", () => {
    const v = view();
    expect(flat(savingsNumbers(v, "stan", "2025-10")[1].text)).toBe("12 mies. +1 200 zł (+63%)");
    expect(flat(savingsNumbers(v, "stan", "2026-10")[1].text)).toBe("12 mies. +1 200 zł (+39%)");
  });
  it("less than twelve months uses the first month with data, including its year; not the retired Lis–lip label", () => {
    const v = view();
    expect(flat(savingsNumbers(v, "stan", "2024-08")[1].text)).toBe("od sty 2024 +700 zł");
    const short = view([item([["2026-03-01", 100000], ["2026-04-01", 150000]])]);
    expect(flat(savingsNumbers(short, "stan", "2026-04")[1].text)).toBe("od mar 2026 +500 zł");
  });
  it("detail rows cover every month with a balance, newest first, not a twelve-row cap", () => {
    const rows = monthRows(view().positions[0]!).rows;
    expect(rows.map((r) => r.month)).toEqual([...months].reverse());
    expect(rows).toHaveLength(34);
    expect(rows.at(-1)!.title).toBe("Styczeń 2024");
  });
  it("usage bucket boundaries include 12+, refuse fractional/negative/non-finite values", () => {
    expect([0, 1, 3, 4, 11, 12, 100].map(monthsBackBucket)).toEqual(["0", "1-3", "1-3", "4-11", "4-11", "12+", "12+"]);
    for (const invalid of [-1, 0.5, NaN, Infinity]) expect(monthsBackBucket(invalid)).toBeNull();
  });
});
