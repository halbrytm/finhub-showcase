import { describe, expect, test } from "vitest";
import { buildItemScreen, buildManualList, manualSummaryLine } from "../../src/lib/manual/view.ts";
import type { ManualItemRecord } from "../../src/lib/manual/data.ts";

const item = (id: string, name: string, item_group: ManualItemRecord["item_group"],
  entries: ManualItemRecord["entries"] = []): ManualItemRecord => ({ id, name, item_group, entries });
const entry = (as_of: string, amount_minor: number, note: string | null = null) =>
  ({ as_of, amount_minor, note, author: "Invented member" });

describe("#71 amended manual screens", () => {
  test("AC24/AC15: groups debt, savings, accounts; stale first within group; missing amount is —", () => {
    const now = new Date("2026-10-05T12:00:00Z");
    const items = [
      item("fresh", "Fresh debt", "zobowiazania", [entry("2026-09-30", 123)]),
      item("cash", "Cash", "konta"),
      item("stale", "Old debt", "zobowiazania", [entry("2026-09-29", 456)]),
      item("savings", "Savings", "oszczednosci"),
    ];
    const list = buildManualList(items, now);
    expect(list.map((g) => g.key)).toEqual(["zobowiazania", "oszczednosci", "konta"]);
    expect(list[0]!.items.map((v) => [v.name, v.asOf, v.stale]))
      .toEqual([["Old debt", "stan na 29.09", true], ["Fresh debt", "stan na 30.09", false]]);
    expect(list[1]!.items[0]!.amount).toBe("—");
    expect(list[2]!.items[0]!.amount).toBe("—");
    expect(manualSummaryLine(items, now)).toContain("3 do aktualizacji");
    expect(buildManualList(items, new Date("2026-10-04T12:00:00Z"))[0]!.items.map(v => v.name))
      .toEqual(["Old debt", "Fresh debt"]); // both fresh: largest balance first (owner 2026-11-19, #267), was creation order
  });

  test("AC6 (owner 2026-10-31: today)/AC7/AC12/AC13: item view uses latest dated balance, date default, label and history fields", () => {
    const view = buildItemScreen(item("debt", "Invented debt", "zobowiazania", [
      entry("2026-09-30", 10000, "New note"), entry("2026-09-29", 20000, "Old note"),
    ]), new Date("2026-10-05T12:00:00Z"));
    // „Stan na” defaults to the day the form opens in Warsaw (supersedes AC6's last day of the previous month).
    expect(view.defaultDate).toBe("2026-10-05");
    expect(view.amountLabel).toBe("Pozostało do spłaty");
    expect(view.currentMinor).toBe(10000);
    expect(view.currentDay).toBe("30.09");
    expect(view.history.map(v => [v.date, v.amount, v.note, v.author])).toEqual([
      ["30.09.2026", "100,00 zł", "New note", "Invented member"],
      ["29.09.2026", "200,00 zł", "Old note", "Invented member"],
    ]);
    expect(buildItemScreen(item("empty", "Empty", "konta"), new Date("2026-10-05T12:00:00Z")).currentMinor).toBeNull();
    // The Warsaw day, not the UTC one: 23:30 UTC on 31.10 (CET) is already 1.11; 21:59 UTC on 30.09 (CEST) is still 30.09.
    expect(buildItemScreen(item("empty", "Empty", "konta"), new Date("2026-10-31T23:30:00Z")).defaultDate).toBe("2026-11-01");
    expect(buildItemScreen(item("empty", "Empty", "konta"), new Date("2026-09-30T21:59:59Z")).defaultDate).toBe("2026-09-30");
    expect(buildItemScreen(item("empty", "Empty", "konta"), new Date("2026-09-30T22:00:00Z")).defaultDate).toBe("2026-10-01");
  });
});

describe("#267 Aktualizacja salda by balance (owner 2026-11-19)", () => {
  test("stale first; within each part the largest balance first; equal balances and no-entry items keep creation order, no-entry last", () => {
    const now = new Date("2026-10-05T12:00:00Z");
    const items = [
      item("a", "Small fresh", "oszczednosci", [entry("2026-10-04", 100)]),
      item("b", "Empty one", "oszczednosci"),
      item("c", "Big fresh", "oszczednosci", [entry("2026-10-04", 9_000)]),
      item("d", "Tie first", "oszczednosci", [entry("2026-10-04", 500)]),
      item("e", "Tie second", "oszczednosci", [entry("2026-10-04", 500)]),
      item("f", "Small stale", "oszczednosci", [entry("2026-09-01", 10)]),
      item("g", "Big stale", "oszczednosci", [entry("2026-09-01", 50_000)]),
      item("h", "Empty two", "oszczednosci"),
    ];
    const names = buildManualList(items, now)[0]!.items.map((v) => v.name);
    const stale = buildManualList(items, now)[0]!.items.filter((v) => v.stale).map((v) => v.name);
    expect(names.slice(0, stale.length)).toEqual(stale);
    const fresh = names.slice(stale.length);
    expect(fresh.filter((n) => !n.startsWith("Empty"))).toEqual(["Big fresh", "Tie first", "Tie second", "Small fresh"]);
    expect(stale.filter((n) => !n.startsWith("Empty"))).toEqual(["Big stale", "Small stale"]);
    expect(names.filter((n) => n.startsWith("Empty"))).toEqual(["Empty one", "Empty two"]);
    const part = (n: string) => (stale.includes(n) ? stale : fresh);
    for (const n of ["Empty one", "Empty two"]) expect(part(n).indexOf(n)).toBeGreaterThan(part(n).length - 3);
  });
});
