/**
 * #216 verifier, pure layer: `_shared/budget/month.ts` against the amended budget spec
 * (.ai/specs/2026-10-19-budget-2027.md §4.4, §4.8, AC50, AC51, AC51a, AC51b) and /cto's Z1–Z6
 * (.ai/review/zero-plan-216-impl.md). Expectations are worked out by hand from the spec's words, never
 * read back from the implementation. Every id, amount and date is invented; no I/O.
 */
import { describe, expect, it } from "vitest";
import type { MonthFigures, MonthViewInput } from "../../supabase/functions/_shared/budget/month.ts";
import type { Flag, Pin, Plan, Side } from "../../supabase/functions/_shared/budget/types.ts";
import { line, plan, row } from "../budget-b5a/fixtures.ts";

// FINHUB_216_MONTH_COPY: a mutated copy of month.ts, outside the repository, for the verifier's mutation runs.
const { budgetMonthView }: typeof import("../../supabase/functions/_shared/budget/month.ts") =
  await import(process.env.FINHUB_216_MONTH_COPY ?? "../../supabase/functions/_shared/budget/month.ts");
function figures(input: Partial<MonthViewInput> = {}): MonthFigures {
  const value = budgetMonthView({ plan: plan(), month: 6, rows: [], pins: [], flags: [], ...input }).figures;
  if (value.kind === "mixed-currencies") throw new Error("Expected PLN figures, got mixed-currencies");
  return value;
}

const pin = (transactionId: string, itemKind: Pin["itemKind"] = "wydatek", part: string | null = null): Pin =>
  ({ transactionId, part, itemId: `invented-item-${itemKind}`, itemKind });
const flag = (transactionId: string, part: string | null = null): Flag => ({ transactionId, part });
const lineOf = (f: MonthFigures, key: string) => [...f.expenseLines, ...f.inflowLines].find(l => l.key === key);
const listed = (f: MonthFigures) => f.outsidePlan.map(e => e.piece.key).sort();
const reasons = (f: MonthFigures) => Object.fromEntries(f.outsidePlan.map(e => [e.piece.key, e.reason]));
/** A section piece's money as the screen shows it: DBIT out (−), CRDT in (+). */
const signed = (e: MonthFigures["outsidePlan"][number]) => (e.piece.row.direction === "DBIT" ? -1 : 1) * e.piece.row.amountMinor;
/** A piece's net in *Wydatki* orientation (positive = money out), as §4.1 writes it. */
const outNet = (e: MonthFigures["outsidePlan"][number]) => -signed(e);

/** food is planned 1 000 zł every month, kids plans 0 every month, salary is income. */
function household(changes: Partial<Plan> = {}, sides: Record<string, Side> = {}): Plan {
  return plan({ food: "wydatki", kids: "wydatki", salary: "przychody", ...sides },
    { lines: [line("food", 100000), line("kids", 0), line("salary", 500000)], ...changes });
}

describe("Z1 / AC51a — a Wydatki line with amount(m) = 0 counts its unpinned DBIT pieces", () => {
  it("its actual includes them; plan 0; the difference is the whole actual (over)", () => {
    const f = figures({ plan: household(), rows: [row("k1", "kids", 5000), row("k2", "kids", 1234)] });
    expect(lineOf(f, "kids")).toMatchObject({ amountMinor: 0, plannedMinor: 0, actualMinor: 6234, differenceMinor: 6234 });
    expect(lineOf(f, "food")).toMatchObject({ actualMinor: 0 });
    expect(f.actualExpensesMinor).toBe(6234);
  });

  it("a CRDT piece on such a line stays in its actual, as before, and is not listed", () => {
    const f = figures({ plan: household(), rows: [row("kd", "kids", 5000), row("kc", "kids", 800, "CRDT")] });
    expect(lineOf(f, "kids")!.actualMinor).toBe(4200); // 5000 out − 800 back
    expect(listed(f)).toEqual(["kd"]);
    expect(f.actualExpensesMinor).toBe(4200);
    const onlyCredit = figures({ plan: household(), rows: [row("kc", "kids", 800, "CRDT")] });
    expect(lineOf(onlyCredit, "kids")!.actualMinor).toBe(-800);
    expect(onlyCredit.outsidePlan).toEqual([]);
  });

  it("Drobne with amount(m) 0: its members' DBIT pieces count in each member's actual and in Drobne's", () => {
    const p = household({ lines: [line("food", 100000), line(null, 0), line("salary", 500000)], drobneMembers: ["a", "b"] },
      { a: "wydatki", b: "wydatki" });
    const f = figures({ plan: { ...p, lines: p.lines.filter(l => l.categoryId !== "kids") },
      rows: [row("a1", "a", 700), row("ac", "a", 100, "CRDT"), row("b1", "b", 300)] });
    const drobne = lineOf(f, "drobne")!;
    expect(drobne).toMatchObject({ plannedMinor: 0, actualMinor: 900, differenceMinor: 900 });
    expect(drobne.members).toEqual([
      { categoryId: "a", retired: false, actualMinor: 600 },
      { categoryId: "b", retired: false, actualMinor: 300 },
    ]);
    expect(listed(f)).toEqual(["a1", "b1"]);
    expect(f.actualExpensesMinor).toBe(900);
  });

  it("amount(m) is the month's own: the same line planned in July does not list July's pieces", () => {
    const p = household({ lines: [line("food", 100000), line("kids", 0, 0, { 7: { amountMinor: 10000, refundMinor: 0 } }), line("salary", 500000)] });
    const june = figures({ plan: p, rows: [row("jun", "kids", 4000)] });
    expect(lineOf(june, "kids")!.actualMinor).toBe(4000);
    expect(listed(june)).toEqual(["jun"]);
    const july = budgetMonthView({ plan: p, month: 7, rows: [row("jul", "kids", 4000, "DBIT", { resolvedDate: "2027-07-15" })], pins: [], flags: [] }).figures as MonthFigures;
    expect(lineOf(july, "kids")).toMatchObject({ plannedMinor: 10000, actualMinor: 4000 });
    expect(july.outsidePlan).toEqual([]);
  });

  it("a refunded line with amount(m) 0 but a refund in m (planned net below zero) still counts and lists its DBIT", () => {
    const p = household({ lines: [line("food", 100000), line("kids", 0, 3000), line("salary", 500000)] });
    const f = figures({ plan: p, rows: [row("k", "kids", 2500)] });
    expect(lineOf(f, "kids")).toMatchObject({ amountMinor: 0, refundMinor: 3000, plannedMinor: -3000, actualMinor: 2500, differenceMinor: 5500 });
    expect(listed(f)).toEqual(["k"]);
  });

  it("a retired category's line kept to the year's end (AC27) is a Wydatki line too: amount(m) 0 counts and lists", () => {
    const p = plan({ gone: "wydatki" }, { categories: [{ id: "gone", active: false }],
      lines: [line("gone", 0, 0, { 1: { amountMinor: 500, refundMinor: 0 } })] });
    const f = figures({ plan: p, rows: [row("d", "gone", 88), row("c", "gone", 18, "CRDT")] });
    expect(lineOf(f, "gone")).toMatchObject({ retired: true, actualMinor: 70 });
    expect(listed(f)).toEqual(["d"]);
    expect(f.actualExpensesMinor).toBe(70);
  });

  it("a line with amount(m) ≠ 0 behaves as before: everything in its actual, nothing listed", () => {
    for (const amount of [5000, -300]) {
      const p = household({ lines: [line("food", 100000), line("kids", amount), line("salary", 500000)] });
      const f = figures({ plan: p, rows: [row("k1", "kids", 7000), row("kc", "kids", 1000, "CRDT")] });
      expect(lineOf(f, "kids")).toMatchObject({ plannedMinor: amount, actualMinor: 6000, differenceMinor: 6000 - amount });
      expect(f.outsidePlan).toEqual([]);
      expect(f.actualExpensesMinor).toBe(6000);
    }
  });

  it("a Przychody line planned 0 is not a Wydatki line: its pieces count in it and are never listed", () => {
    const p = household({ lines: [line("food", 100000), line("kids", 0), line("salary", 0)] });
    const f = figures({ plan: p, rows: [row("sd", "salary", 400), row("sc", "salary", 9000, "CRDT")] });
    expect(lineOf(f, "salary")!.actualMinor).toBe(8600);
    expect(f.outsidePlan).toEqual([]);
  });
});

describe("Z2 / AC50, AC51 — listed in „Nieplanowane” and counted exactly once", () => {
  // The whole month, one of each kind of piece. Hand-worked:
  //   food line   = f1 30000 − f2 2000                      = 28000   (fx flagged: out)
  //   kids line   = k1 5000 + k2 2500 − kc 1000             =  6500   (kf flagged, kp pinned: out)
  //   drobne      = a1 1200                                  =  1200   (plan 200 zł, not over)
  //   one-offs    = fx 15000 + kf 4000                       = 19000
  //   pinned to a wydatek item = kp 6000 + gp 300 + sp 700   =  7000   (sp is an income-side piece)
  //   retired without a line, neither flagged nor pinned = g1 900
  //   actual expenses = 28000 + 6500 + 1200 + 19000 + 7000 + 900 = 62600
  //   …which is also the plain sum over every counted Wydatki-or-wydatek piece, each once:
  //   30000 − 2000 + 15000 + 5000 + 2500 − 1000 + 4000 + 6000 + 1200 + 900 + 300 + 700 = 62600.
  const p = household({ lines: [line("food", 100000), line("kids", 0), line(null, 20000), line("salary", 500000)],
    drobneMembers: ["a"], categories: ["food", "kids", "salary", "a", "gone"].map(id => ({ id, active: id !== "gone" })) },
  { a: "wydatki", gone: "wydatki" });
  const rows = [row("f1", "food", 30000), row("f2", "food", 2000, "CRDT"), row("fx", "food", 15000),
    row("k1", "kids", 5000), row("k2", "kids", 2500), row("kc", "kids", 1000, "CRDT"), row("kf", "kids", 4000),
    row("kp", "kids", 6000), row("a1", "a", 1200), row("g1", "gone", 900), row("gp", "gone", 300),
    row("s1", "salary", 500000, "CRDT"), row("sp", "salary", 700)];
  const pins = [pin("kp"), pin("gp"), pin("sp")], flags = [flag("fx"), flag("kf")];
  const f = figures({ plan: p, rows, pins, flags });

  it("the zero-plan line's unpinned DBIT pieces are listed with reason linia_bez_kwoty; its CRDT and pinned are not", () => {
    expect(reasons(f)).toEqual({ fx: "jednorazowy", kf: "jednorazowy", k1: "linia_bez_kwoty", k2: "linia_bez_kwoty",
      g1: "kategoria_wycofana", gp: "kategoria_wycofana" });
    expect(new Set(f.outsidePlan.map(e => e.piece.key)).size).toBe(f.outsidePlan.length); // each once
  });

  it("the lines and the month's actual are the hand-worked figures", () => {
    expect(f.expenseLines.map(l => [l.key, l.actualMinor])).toEqual([["food", 28000], ["kids", 6500], ["drobne", 1200]]);
    expect(f.oneOffs.map(o => [o.categoryId, o.netMinor])).toEqual([["food", 15000], ["kids", 4000]]);
    expect(f.actualExpensesMinor).toBe(62600);
    expect(f.actualInflowsMinor).toBe(500000);
  });

  it("reconciliation: actual = Σ line actuals + one-offs + pinned + the section's pieces not already in a line, one-off or item", () => {
    // The identity, in words: every counted Wydatki-or-wydatek piece sits in exactly one of four places —
    // a line's actual, a „jednorazowe” row, an item (pinned), or nowhere but the section (a retired category
    // without a line). The section also lists pieces that sit in one of the first three (zero-plan DBITs are in
    // their line, one-offs in their row, a pinned retired piece in its item), so only its remainder is added.
    const pinnedToExpenseItem = rows.filter(r => pins.some(x => x.transactionId === r.id && x.itemKind === "wydatek"))
      .reduce((s, r) => s + (r.direction === "DBIT" ? r.amountMinor : -r.amountMinor), 0);
    expect(pinnedToExpenseItem).toBe(7000);
    const sectionOnly = f.outsidePlan.filter(e => !e.piece.flagged && e.piece.pin === null && e.reason !== "linia_bez_kwoty");
    expect(sectionOnly.map(e => e.piece.key)).toEqual(["g1"]);
    const reconciled = f.expenseLines.reduce((s, l) => s + l.actualMinor, 0)
      + f.oneOffs.filter(o => o.side === "wydatki").reduce((s, o) => s + o.netMinor, 0)
      + pinnedToExpenseItem
      + sectionOnly.reduce((s, e) => s + outNet(e), 0);
    expect(reconciled).toBe(f.actualExpensesMinor);
    // The old identity (every unflagged section piece added on top) now double-counts the zero-plan DBITs.
    const naive = f.expenseLines.reduce((s, l) => s + l.actualMinor, 0) + 19000 + 7000
      + f.outsidePlan.filter(e => !e.piece.flagged && e.piece.pin === null).reduce((s, e) => s + outNet(e), 0);
    expect(naive - f.actualExpensesMinor).toBe(7500); // k1 + k2, counted twice
  });

  it("the section's „Razem” is its own sum, not the month's actual", () => {
    const total = f.outsidePlan.reduce((s, e) => s + signed(e), 0);
    expect(total).toBe(-(15000 + 4000 + 5000 + 2500 + 900 + 300));
    expect(-total).not.toBe(f.actualExpensesMinor);
  });
});

describe("Z3 / AC51b — flagged pieces: listed, out of their line's actual", () => {
  it("a flagged piece on a zero-plan line is in the section as a one-off and out of the line, even though the line plans 0", () => {
    const f = figures({ plan: household(), rows: [row("kd", "kids", 1000), row("kf", "kids", 4000)], flags: [flag("kf")] });
    expect(lineOf(f, "kids")!.actualMinor).toBe(1000);
    expect(reasons(f)).toEqual({ kd: "linia_bez_kwoty", kf: "jednorazowy" });
    expect(f.outsidePlan.find(e => e.piece.key === "kf")!.piece.flagged).toBe(true);
    expect(f.outsidePlan.find(e => e.piece.key === "kd")!.piece.flagged).toBe(false);
    expect(f.oneOffs).toMatchObject([{ categoryId: "kids", lineKey: "kids", netMinor: 4000 }]);
    expect(f.actualExpensesMinor).toBe(5000);
  });

  it("a flagged Drobne member piece with Drobne at 0 stays out of the member's and Drobne's actual", () => {
    const p = plan({ a: "wydatki" }, { lines: [line(null, 0)], drobneMembers: ["a"] });
    const f = figures({ plan: p, rows: [row("a1", "a", 600), row("af", "a", 50)], flags: [flag("af")] });
    expect(lineOf(f, "drobne")).toMatchObject({ actualMinor: 600, members: [{ categoryId: "a", actualMinor: 600 }] });
    expect(reasons(f)).toEqual({ a1: "linia_bez_kwoty", af: "jednorazowy" });
  });
});

describe("Z4 — a piece that takes a planned line over its plan is not listed", () => {
  it("a category line, Drobne and a refunded line planned to net 0 go over without anything listed", () => {
    const p = plan({ food: "wydatki", a: "wydatki", refunded: "wydatki" },
      { lines: [line("food", 10000), line(null, 1000), line("refunded", 5000, 5000)], drobneMembers: ["a"] });
    const f = figures({ plan: p, rows: [row("f1", "food", 8000), row("f2", "food", 5000), row("a1", "a", 3000), row("r1", "refunded", 100)] });
    expect(lineOf(f, "food")).toMatchObject({ actualMinor: 13000, differenceMinor: 3000 });
    expect(lineOf(f, "drobne")).toMatchObject({ actualMinor: 3000, differenceMinor: 2000 });
    expect(lineOf(f, "refunded")).toMatchObject({ plannedMinor: 0, actualMinor: 100, differenceMinor: 100 });
    expect(f.outsidePlan).toEqual([]);
  });
});

describe("#216 adversarial", () => {
  it("a zero-plan line whose only piece is pinned: counts in the item, not in the line, not in the section", () => {
    for (const kind of ["wydatek", "wplyw"] as const) {
      const f = figures({ plan: household(), rows: [row("kp", "kids", 6000)], pins: [pin("kp", kind)] });
      expect(lineOf(f, "kids")!.actualMinor).toBe(0);
      expect(f.outsidePlan).toEqual([]);
      expect(f.actualExpensesMinor).toBe(kind === "wydatek" ? 6000 : 0);
      expect(f.actualInflowsMinor).toBe(kind === "wplyw" ? -6000 : 0);
    }
  });

  it("a split: the part on the zero-plan line is listed and counted there; the remainder on the planned line is neither listed nor double-counted", () => {
    const rows = [row("s", "food", 10000, "DBIT", { extraParts: [{ categoryId: "kids", amountMinor: 3000 }] })];
    const f = figures({ plan: household(), rows });
    expect(lineOf(f, "food")!.actualMinor).toBe(7000);
    expect(lineOf(f, "kids")!.actualMinor).toBe(3000);
    expect(reasons(f)).toEqual({ "s:kids": "linia_bez_kwoty" });
    expect(f.outsidePlan[0]!.piece.row.amountMinor).toBe(3000);
    expect(f.actualExpensesMinor).toBe(10000);
  });

  it("a split the other way round: the remainder on the zero-plan line, the part pinned or flagged", () => {
    const rows = [row("s", "kids", 10000, "DBIT", { extraParts: [{ categoryId: "food", amountMinor: 3000 }] })];
    const pinnedPart = figures({ plan: household(), rows, pins: [pin("s", "wydatek", "food")] });
    expect(lineOf(pinnedPart, "kids")!.actualMinor).toBe(7000);
    expect(lineOf(pinnedPart, "food")!.actualMinor).toBe(0);
    expect(reasons(pinnedPart)).toEqual({ s: "linia_bez_kwoty" });
    expect(pinnedPart.actualExpensesMinor).toBe(10000);
    const flaggedRemainder = figures({ plan: household(), rows, flags: [flag("s")] });
    expect(lineOf(flaggedRemainder, "kids")!.actualMinor).toBe(0);
    expect(lineOf(flaggedRemainder, "food")!.actualMinor).toBe(3000);
    expect(reasons(flaggedRemainder)).toEqual({ s: "jednorazowy" });
    expect(flaggedRemainder.actualExpensesMinor).toBe(10000);
  });

  it("pieces outside the month, outside totals or uncategorised neither count in the zero-plan line nor list", () => {
    const f = figures({ plan: household(), rows: [row("may", "kids", 100, "DBIT", { resolvedDate: "2027-05-31" }),
      row("jul", "kids", 100, "DBIT", { resolvedDate: "2027-07-01" }), row("ex", "kids", 100, "DBIT", { excludedFromTotals: true }),
      row("own", "kids", 100, "DBIT", { categoryIsOwnTransfer: true }), row("in", "kids", 100, "DBIT", { resolvedDate: "2027-06-30" })] });
    expect(lineOf(f, "kids")!.actualMinor).toBe(100);
    expect(listed(f)).toEqual(["in"]);
    expect(f.actualExpensesMinor).toBe(100);
  });

  it("a retired category without a line is unchanged: listed, in no line, in the month's actual once", () => {
    const p = plan({ gone: "wydatki", food: "wydatki" }, { categories: [{ id: "gone", active: false }, { id: "food", active: true }],
      lines: [line("food", 1000)] });
    const f = figures({ plan: p, rows: [row("g", "gone", 400), row("gc", "gone", 100, "CRDT")] });
    expect(f.expenseLines.map(l => [l.key, l.actualMinor])).toEqual([["food", 0]]);
    expect(reasons(f)).toEqual({ g: "kategoria_wycofana", gc: "kategoria_wycofana" });
    expect(f.actualExpensesMinor).toBe(300);
  });
});
