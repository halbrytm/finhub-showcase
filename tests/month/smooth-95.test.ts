/** Independent #95 AC2/3/5/7 probes. All money and names are invented. */
import { readFileSync, writeFileSync } from "node:fs";
import { expect, it } from "vitest";
import { computeMonthSummary, type MonthRow } from "../../supabase/functions/_shared/month/summary.ts";
import type { ListRow } from "../../supabase/functions/_shared/transactions/filter.ts";
import { buildMiesiac } from "../../src/lib/miesiac/view.ts";

const names: Record<string, string> = { a: "Alfa", b: "Brama", c: "Cedr", d: "Dom", e: "Echo", f: "Fala", g: "Góra", h: "Hala", income: "Invented income" };
const row = (categoryId: string | null, amountMinor: number, direction: "DBIT" | "CRDT" = "DBIT", patch: Partial<MonthRow> = {}): MonthRow => ({
  categoryId, amountMinor, direction, currency: "PLN", categoryIsOwnTransfer: false,
  excludedFromTotals: false, colorGroup: categoryId === null ? null : "dom", ...patch,
});
const current = [row("g", 200), row("f", 300), row("h", 200), row(null, 100),
  row("e", 400), row("d", 500), row("c", 600), row("b", 700), row("a", 1000), row("a", 200, "CRDT"), row("income", 1234, "CRDT"),
  row("zero", 44), row("zero", 44, "CRDT"), row("excluded", 999999, "DBIT", { excludedFromTotals: true }),
  row("own", 888888, "DBIT", { categoryIsOwnTransfer: true })];
const previous = [row("f", 100), row("g", 100), row(null, 50), row("a", 400), row("income", 1000, "CRDT")];
function summary(rows = current, prev = previous) {
  const result = computeMonthSummary({ rows, previousRows: prev, currency: "PLN", categoryName: id => names[id] });
  if (result.kind) throw Error("Mixed fixture");
  return result;
}
function view(rows = current, closed = false) {
  const data = (rs: MonthRow[]) => ({ rows: rs.map((r, i): ListRow => ({ ...r, id: `invented-${i}`, accountId: "invented",
    resolvedDate: "2025-04-15", merchantDisplay: "Invented", descriptionRaw: null })), pendingIds: [], newIds: [], accounts: [],
    categories: Object.entries(names).map(([id, name]) => ({ id, name, active: true, isOwnTransfer: false, colorGroup: "dom" as const })) });
  return buildMiesiac({ month: data(rows), previous: data(previous), closed, connections: [], manualItems: [], uploadedAccounts: [], gapCount: 0 },
    "2025-04", new Date("2026-10-09T12:00:00Z"));
}

it("AC5: rest members net refunds, keep spending/tie order, shares use all Wydatki, and omit changes", () => {
  const s = summary();
  // #203: lines run to 80% of Wydatki (3300 of 3800 crosses at f), so g, h and uncategorised fold (was top 5).
  expect(s.expenses.lines.map(l => l.categoryId)).toEqual(["a", "b", "c", "d", "e", "f"]);
  expect(s.expenses.rest).toEqual({ categoryCount: 3, netMinor: -500, sharePercent: 13,
    previousNetMinor: -150, changeMinor: 350, changePercent: 233, members: [
      { categoryId: "g", colorGroup: "dom", netMinor: -200, sharePercent: 5 },
      { categoryId: "h", colorGroup: "dom", netMinor: -200, sharePercent: 5 },
      { categoryId: null, colorGroup: null, netMinor: -100, sharePercent: 3 },
    ] });
  expect(s.balance).toEqual({ incomeMinor: 1234, expensesMinor: -3800, remainderMinor: -2566 });
  const figures = view().figures;
  if (!figures.available) throw Error("Missing figures");
  expect(figures.expenses.lines.at(-1)?.members?.map(l => [l.key, l.amount, l.detail, l.aside])).toEqual([
    ["g", "−2,00 zł", "5% wydatków", null],
    ["h", "−2,00 zł", "5% wydatków", null], ["uncategorised", "−1,00 zł", "3% wydatków", null],
  ]);
});

// #203: "exactly one bar rest at six" became "one left over is a line; a rest needs two" under the 80% rule.
it("AC5/7: no rest for 0–5 categories, one left over is a line, ties at cutoff independent of input order", () => {
  for (let n = 0; n <= 5; n++) expect(summary(current.filter(r => ["a", "b", "c", "d", "e"].slice(0, n).includes(r.categoryId ?? "")), []).expenses.rest).toBeNull();
  const six = [row("a", 800), row("b", 700), row("c", 600), row("d", 500), row("e", 400), row("f", 300)];
  expect(summary(six, []).expenses.rest).toBeNull();
  expect(summary([...six, row("g", 300)], []).expenses.rest).toMatchObject({ categoryCount: 2, netMinor: -600,
    members: [{ categoryId: "f", netMinor: -300, sharePercent: 8 }, { categoryId: "g", netMinor: -300, sharePercent: 8 }] });
  // 700 of 1000 after a and b; the 80% cutoff falls among three tied at 100, broken by name.
  const tied = [row("e", 100), row("d", 100), row("c", 100), row("b", 300), row("a", 400)];
  expect(summary(tied, []).expenses.lines.map(l => l.categoryId)).toEqual(["a", "b", "c"]);
  expect(summary(tied, []).expenses.rest?.members.map(m => m.categoryId)).toEqual(["d", "e"]);
  expect(summary([...tied].reverse(), [])).toEqual(summary(tied, []));
  const figures = view().figures;
  if (!figures.available) throw Error("Missing figures");
  expect(figures.expenses.lines.map(l => [l.key, l.weight])).toEqual([["a", 800], ["b", 700], ["c", 600], ["d", 500], ["e", 400], ["f", 300], ["rest", 500]]);
  expect(figures.expenses.lines.at(-1)?.href).toBeNull();
});

it("AC2/3: every income, expense and member href names same month, only category or bez, default view, open or closed", () => {
  for (const closed of [false, true]) for (const rows of [current, [row("invented&bez=1?", 100)], [row(null, 9999), row("a", 100)], [row(null, 9999, "CRDT"), row("a", 100, "CRDT")]]) {
    const figures = view(rows, closed).figures;
    if (!figures.available) throw Error("Missing figures");
    for (const section of [figures.income, figures.expenses]) for (const line of section.lines.flatMap(l => l.members ?? [l])) {
      const url = new URL(line.href!, "http://invented.invalid");
      expect(url.pathname).toBe("/transakcje");
      // `zakres=miesiac` added by package 3 task 2: a Miesiąc link shows that one month (spec §4.3).
      expect(Object.fromEntries(url.searchParams)).toEqual(line.key === "uncategorised"
        ? { miesiac: "2025-04", bez: "1", zakres: "miesiac" } : { miesiac: "2025-04", kategoria: line.key, zakres: "miesiac" });
    }
  }
});

it("AC7: all pre-95 summary and view bytes unchanged (independent historical capture)", () => {
  // Strip ONLY the two intentional additions. Preserve every old total, comparison, segment,
  // label, group, weight, footnote, checklist href and uncategorised href.
  const results = [current, [], current.slice(0, 6), current.map(r => ({ ...r, direction: r.direction === "DBIT" ? "CRDT" as const : "DBIT" as const }))]
    .map(rows => [summary(rows), view(rows)]);
  const payload = JSON.stringify(results, function (this: Record<string, unknown>, key, value) {
    // #229 A adds `txFacts` to every drawn row (usage transaction context), by design; stripped (verifier, 2026-11-06).
    return (key === "members" && ("categoryCount" in this || "weight" in this)) || (key === "href" && "weight" in this) || key === "txFacts" ? undefined
      // Package 3 task 2 adds `zakres=miesiac` to every Miesiąc link by design (transaction list spec §4.3);
      // #107 also adds it to the provider query. Its new value is asserted in tests/list-3b-client/month-address.test.ts;
      // strip only that intentional addition, keeping every historical figure pinned.
      : (key === "href" || key === "query") && typeof value === "string" ? value.replace("&zakres=miesiac", "") : value;
  });
  for (const name of ["FINHUB95_WRITE", "FINHUB95_READ"]) {
    const path = process.env[name];
    if (path && !path.startsWith("/private/tmp/finhub-95-")) throw Error("Unsafe baseline path");
  }
  if (process.env.FINHUB95_WRITE) writeFileSync(process.env.FINHUB95_WRITE, payload);
  if (process.env.FINHUB95_READ) expect(payload).toBe(readFileSync(process.env.FINHUB95_READ, "utf8"));
  if (!process.env.FINHUB95_WRITE) expect(payload).toBe(readFileSync(new URL("./smooth-95-baseline.json", import.meta.url), "utf8"));
  expect(JSON.parse(payload)[0][0].balance).toEqual({ incomeMinor: 1234, expensesMinor: -3800, remainderMinor: -2566 });
});
