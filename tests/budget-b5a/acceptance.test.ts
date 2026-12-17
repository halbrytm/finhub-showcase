import { describe, expect, it } from "vitest";
import { budgetMonthView } from "../../supabase/functions/_shared/budget/month.ts";
import { baseNets, baseNetsOfYear, countedPieces, countedPiecesOfYear, mixedCurrenciesOf, netOn, partOf, pieceKey } from "../../supabase/functions/_shared/budget/pieces.ts";
import type { Flag, Pin, PieceInput, Side } from "../../supabase/functions/_shared/budget/types.ts";
import { figures, item, line, plan, row } from "./fixtures.ts";

const pin = (transactionId: string, itemKind: Pin["itemKind"] = "wydatek", part: string | null = null): Pin =>
  ({ transactionId, part, itemId: `invented-${itemKind}-2028`, itemKind });
const flag = (transactionId: string, part: string | null = null): Flag => ({ transactionId, part });
const input = (rows: PieceInput["rows"], pins: Pin[] = [], flags: Flag[] = []): PieceInput =>
  ({ rows, pins, flags, sides: new Map([["expense", "wydatki"], ["income", "przychody"], ["outside", "poza_planem"]]) });
const lineActual = (f: ReturnType<typeof figures>, key: string) =>
  [...f.expenseLines, ...f.inflowLines].find(l => l.key === key)?.actualMinor;
const outsideKeys = (f: ReturnType<typeof figures>) => f.outsidePlan.map(e => e.piece.key).sort();

describe("B5a acceptance — spec §4 and §5, no I/O", () => {
  it("AC8/AC49 suggestions change no planned figure; keeping adds only this month's payments/refunds", () => {
    const p = plan(undefined, { lines: [line("expense", 501, 101), line("income", 1200)],
      items: [item("kept-expense", "wydatek"), item("kept-income", "wplyw"),
        item("suggest-expense", "wydatek", true), item("suggest-income", "wplyw", true)] });
    const f = figures({ plan: p });
    expect(f.plannedExpensesMinor).toBe(1041); // 501 - 101 + 700 + 31 - 90
    expect(f.plannedInflowsMinor).toBe(1931); // 1200 + 700 + 31
    expect(figures({ plan: { ...p, items: p.items.filter(i => !i.suggestion) } })).toEqual(f);
    const kept = figures({ plan: { ...p, items: p.items.map(i => ({ ...i, suggestion: false })) } });
    expect(kept.plannedExpensesMinor).toBe(1682);
    expect(kept.plannedInflowsMinor).toBe(2662);
    expect(f.actualExpensesMinor).toBe(0);
    expect(f.actualInflowsMinor).toBe(0);
  });

  it("AC12 outside categories have no line or unpinned actual even with stored nonzero line rows", () => {
    const p = plan({ outside: "poza_planem" }, { lines: [line("outside", 9900, 99)] });
    const f = figures({ plan: p, rows: [row("debit", "outside", 111), row("credit", "outside", 222, "CRDT")] });
    expect(f).toMatchObject({ plannedExpensesMinor: 0, plannedInflowsMinor: 0,
      actualExpensesMinor: 0, actualInflowsMinor: 0, expenseLines: [], inflowLines: [], outsidePlan: [], oneOffs: [] });
    const pinned = figures({ plan: p, rows: [row("debit", "outside", 111), row("credit", "outside", 222, "CRDT")],
      pins: [pin("debit"), pin("credit", "wplyw")] });
    expect(pinned.actualExpensesMinor).toBe(111);
    expect(pinned.actualInflowsMinor).toBe(222);
    expect(pinned.expenseLines).toEqual([]);
    expect(pinned.inflowLines).toEqual([]);
  });

  it("AC16 base nets exclude pins, flags, excluded, own transfers and paired rows; sides set direction", () => {
    const rows = [row("d", "expense", 800), row("c", "expense", 300, "CRDT"),
      row("ic", "income", 900, "CRDT"), row("id", "income", 250),
      row("pin", "expense", 91), row("flag", "expense", 92),
      row("excluded", "expense", 10000, "DBIT", { excludedFromTotals: true }),
      row("own", "expense", 20000, "DBIT", { categoryIsOwnTransfer: true }),
      row("paired", "income", 30000, "CRDT", { paired: true })];
    const args = input(rows, [pin("pin"), pin("excluded")], [flag("flag"), flag("own")]);
    expect(baseNets(countedPieces(args, 2027, 6))).toEqual(new Map([
      ["expense", { categoryId: "expense", side: "wydatki", netMinor: 500 }],
      ["income", { categoryId: "income", side: "przychody", netMinor: 650 }],
    ]));
    const f = figures({ rows, pins: args.pins, flags: args.flags });
    expect(lineActual(f, "expense")).toBe(500);
    expect(lineActual(f, "income")).toBe(650);
    expect(f.actualExpensesMinor).toBe(683); // base + pinned + flagged
    expect(f.actualInflowsMinor).toBe(650);
  });

  // #216 (spec §4.4, AC51a, 2026-10-30): a zero-amount line's DBIT is listed AND stays in the line's actual.
  // Was: removed from the line (actual −100). Re-expressed by the #216 verifier.
  it("AC16/AC49/AC51/AC51a zero amount lists DBIT only and keeps it in the line; negative amount and negative refund remain valid", () => {
    const rows = [row("d", "expense", 350), row("c", "expense", 100, "CRDT")];
    const zero = figures({ plan: plan(undefined, { lines: [line("expense", 0, -25), line("income", -200)] }), rows });
    expect(lineActual(zero, "expense")).toBe(250);
    expect(outsideKeys(zero)).toEqual(["d"]);
    expect(zero.plannedExpensesMinor).toBe(25);
    expect(zero.plannedInflowsMinor).toBe(-200);
    const negative = figures({ plan: plan(undefined, { lines: [line("expense", -300, -25), line("income", 0)] }), rows });
    expect(negative.expenseLines[0]).toMatchObject({ amountMinor: -300, refundMinor: -25,
      plannedMinor: -275, actualMinor: 250, differenceMinor: 525 });
    expect(negative.plannedExpensesMinor).toBe(-275);
    expect(negative.actualExpensesMinor).toBe(250);
    expect(negative.outsidePlan).toEqual([]);
  });

  it("AC22 Drobne sums member actuals, lists each member, and excludes their flagged/pinned pieces", () => {
    const p = plan({ a: "wydatki", b: "wydatki", other: "wydatki" },
      { lines: [line(null, 700, 60), line("other", 200)], drobneMembers: ["b", "a"] });
    const f = figures({ plan: p, rows: [row("a-d", "a", 500), row("a-c", "a", 100, "CRDT"),
      row("b-d", "b", 80), row("b-c", "b", 200, "CRDT"), row("p", "a", 90), row("f", "b", 91)],
      pins: [pin("p")], flags: [flag("f")] });
    expect(f.expenseLines.map(l => l.key)).toEqual(["drobne", "other"]);
    expect(f.expenseLines[0]).toMatchObject({ plannedMinor: 640, actualMinor: 280,
      members: [{ categoryId: "b", actualMinor: -120 }, { categoryId: "a", actualMinor: 400 }] });
    expect(f.oneOffs[0]).toMatchObject({ categoryId: "b", lineKey: "drobne", netMinor: 91 });
    expect(f.actualExpensesMinor).toBe(461);
  });

  // #216 (AC51a): a zero Drobne line lists its members' DBITs and keeps them in each member's actual.
  // Was: moved out of the members (−23, −56). Re-expressed by the #216 verifier.
  it("AC22/AC51/AC51a a zero Drobne line lists its members' DBITs and keeps them, with each CRDT, in its own actual", () => {
    const p = plan({ a: "wydatki", b: "wydatki" }, { lines: [line(null, 0)], drobneMembers: ["a", "b"] });
    const f = figures({ plan: p, rows: [row("ad", "a", 123), row("ac", "a", 23, "CRDT"),
      row("bd", "b", 456), row("bc", "b", 56, "CRDT"), row("bp", "b", 10)], pins: [pin("bp")] });
    expect(f.expenseLines[0]).toMatchObject({ actualMinor: 500,
      members: [{ categoryId: "a", actualMinor: 100 }, { categoryId: "b", actualMinor: 400 }] });
    expect(outsideKeys(f)).toEqual(["ad", "bd"]);
    expect(f.actualExpensesMinor).toBe(510);
  });

  it.each([1, 12])("AC27 retired line survives a nonzero amount in month %i, even if viewed month is zero", nonzeroMonth => {
    const p = plan({ retired: "wydatki" }, { categories: [{ id: "retired", active: false }],
      lines: [line("retired", 0, 0, { [nonzeroMonth]: { amountMinor: -1, refundMinor: 0 } })] });
    const f = figures({ plan: p, rows: [row("d", "retired", 88), row("c", "retired", 18, "CRDT")] });
    expect(f.expenseLines).toHaveLength(1);
    // #216 (AC51a): the kept line plans 0 in the viewed month, so its DBIT is listed and stays in it (was −18).
    expect(f.expenseLines[0]).toMatchObject({ key: "retired", retired: true, actualMinor: 70 });
    expect(outsideKeys(f)).toEqual(["d"]);
  });

  it.each(["wydatki", "przychody"] as const)("AC28/AC51 all-zero retired %s line disappears and both directions are outside", side => {
    const p = plan({ retired: side }, { categories: [{ id: "retired", active: false }], lines: [line("retired", 0)] });
    const f = figures({ plan: p, rows: [row("d", "retired", 88), row("c", "retired", 18, "CRDT")] });
    expect(f.expenseLines).toEqual([]);
    expect(f.inflowLines).toEqual([]);
    expect(outsideKeys(f)).toEqual(["c", "d"]);
    expect(f.actualExpensesMinor).toBe(side === "wydatki" ? 70 : 0);
    expect(f.actualInflowsMinor).toBe(side === "przychody" ? -70 : 0);
    expect(f.outsidePlan.every(e => e.reason === "kategoria_wycofana")).toBe(true);
    expect(figures({ plan: { ...p, lines: [] }, rows: [row("d", "retired", 88), row("c", "retired", 18, "CRDT")] })).toEqual(f);
  });

  it("AC40/AC51 flagged expenses appear in category one-offs AND outside once, not line actual", () => {
    const f = figures({ rows: [row("d", "expense", 400), row("c", "expense", 75, "CRDT"), row("plain", "expense", 30)],
      flags: [flag("d"), flag("c")] });
    expect(lineActual(f, "expense")).toBe(30);
    expect(f.oneOffs).toHaveLength(1);
    expect(f.oneOffs[0]).toMatchObject({ categoryId: "expense", side: "wydatki", lineKey: "expense", netMinor: 325 });
    expect(f.oneOffs[0]?.pieces.map(p => p.key)).toEqual(["d", "c"]);
    expect(outsideKeys(f)).toEqual(["c", "d"]);
    expect(f.outsidePlan.map(e => e.reason)).toEqual(["jednorazowy", "jednorazowy"]);
    expect(f.actualExpensesMinor).toBe(355);
  });

  it("AC16/AC49/AC51 flagged income is a one-off, not line actual and never outside", () => {
    const f = figures({ rows: [row("c", "income", 500, "CRDT"), row("d", "income", 50), row("plain", "income", 90, "CRDT")],
      flags: [flag("c"), flag("d")] });
    expect(lineActual(f, "income")).toBe(90);
    expect(f.oneOffs[0]).toMatchObject({ categoryId: "income", side: "przychody", lineKey: "income", netMinor: 450 });
    expect(f.outsidePlan).toEqual([]);
    expect(f.actualInflowsMinor).toBe(540);
  });

  it("AC50 split remainder pinned, one part flagged and one plain: three keys and three placements", () => {
    const p = plan({ expense: "wydatki", a: "wydatki", b: "przychody" });
    const rows = [row("split", "expense", 1000, "DBIT", {
      extraParts: [{ categoryId: "a", amountMinor: 300 }, { categoryId: "b", amountMinor: 200 }] })];
    const pins = [pin("split", "wplyw")], flags = [flag("split", "a")];
    const pieces = countedPieces({ rows, pins, flags, sides: p.sides }, 2027, 6);
    expect(pieces.map(p => [p.key, p.part, p.row.amountMinor, p.flagged, p.pin?.itemKind])).toEqual([
      ["split", null, 500, false, "wplyw"], ["split:a", "a", 300, true, undefined], ["split:b", "b", 200, false, undefined],
    ]);
    expect(pieces.map(p => partOf(p.row))).toEqual([null, "a", "b"]);
    const f = figures({ plan: p, rows, pins, flags });
    expect(lineActual(f, "expense")).toBe(0);
    expect(lineActual(f, "a")).toBe(0);
    expect(lineActual(f, "b")).toBe(-200);
    expect(outsideKeys(f)).toEqual(["split:a"]);
    expect(f.oneOffs[0]?.pieces.map(p => p.key)).toEqual(["split:a"]);
    expect(f.actualExpensesMinor).toBe(300);
    expect(f.actualInflowsMinor).toBe(-700);
  });

  it("AC49/AC50 cross-side and another-year pins count by item kind, not category or plan items", () => {
    const f = figures({ rows: [row("income-debit", "income", 300), row("income-credit", "income", 100, "CRDT"),
      row("expense-credit", "expense", 700, "CRDT"), row("expense-debit", "expense", 200)],
      pins: [pin("income-debit"), pin("income-credit"), pin("expense-credit", "wplyw"), pin("expense-debit", "wplyw")] });
    expect(f.actualExpensesMinor).toBe(200);
    expect(f.actualInflowsMinor).toBe(500);
    expect(lineActual(f, "expense")).toBe(0);
    expect(lineActual(f, "income")).toBe(0);
    expect(f.outsidePlan).toEqual([]);
  });

  it("AC50 complete month reconciles lines + one-offs + outside + pins without double-counting mirrored one-offs", () => {
    const p = plan({ e: "wydatki", i: "przychody", z: "wydatki", r: "wydatki", a: "wydatki", b: "wydatki", o: "poza_planem" }, {
      lines: [line("e"), line("i"), line("z", 0), line("r", 0), line(null)], drobneMembers: ["a", "b"],
      categories: ["e", "i", "z", "r", "a", "b", "o"].map(id => ({ id, active: id !== "r" })) });
    const rows = [row("ed", "e", 1000), row("ec", "e", 100, "CRDT"), row("ic", "i", 2000, "CRDT"), row("id", "i", 200),
      row("ef", "e", 300), row("if", "i", 400, "CRDT"), row("zd", "z", 500), row("zc", "z", 50, "CRDT"),
      row("rd", "r", 600), row("rc", "r", 60, "CRDT"), row("ad", "a", 700), row("bc", "b", 70, "CRDT"),
      row("pe", "i", 800), row("pi", "e", 900, "CRDT"), row("outside", "o", 10000), row("uncat", null, 20000),
      row("excluded", "e", 30000, "DBIT", { excludedFromTotals: true })];
    const pins = [pin("pe"), pin("pi", "wplyw")], flags = [flag("ef"), flag("if")];
    const f = figures({ plan: p, rows, pins, flags });
    // #216 (AC51a): z plans 0, so zd (500) is listed AND stays in z's actual: 500 − 50 = 450 (was −50).
    expect(f.expenseLines.map(l => [l.key, l.actualMinor])).toEqual([["e", 900], ["z", 450], ["drobne", 630]]);
    expect(f.inflowLines.map(l => [l.key, l.actualMinor])).toEqual([["i", 1800]]);
    expect(outsideKeys(f)).toEqual(["ef", "rc", "rd", "zd"]);
    expect(f.oneOffs.map(o => [o.categoryId, o.netMinor])).toEqual([["e", 300], ["i", 400]]);
    expect(1000 + 300 + 500 + 600 + 700 + 800 - 100 - 50 - 60 - 70).toBe(3620);
    expect(f.actualExpensesMinor).toBe(3620); // 900 + 450 + 630 + 300 + 600 - 60 + 800
    expect(f.actualInflowsMinor).toBe(3100); // 1800 + 400 + 900
    // Wydatki one-offs are deliberately mirrored in outsidePlan: include their keys only once. Since #216 the
    // zero-plan DBITs (reason linia_bez_kwoty) are mirrored too — they are in their line — so leave them out here.
    const notInALine = (e: (typeof f.outsidePlan)[number]) => !e.piece.flagged && e.reason !== "linia_bez_kwoty";
    const detailsSum = f.expenseLines.reduce((s, l) => s + l.actualMinor, 0)
      + f.inflowLines.reduce((s, l) => s + l.actualMinor, 0)
      + f.oneOffs.reduce((s, o) => s + o.netMinor, 0)
      + f.outsidePlan.filter(notInALine).reduce((s, e) => s + (e.piece.row.direction === "DBIT" ? 1 : -1) * e.piece.row.amountMinor, 0)
      + 800 + 900;
    expect(detailsSum).toBe(6720);
    expect(f.actualExpensesMinor + f.actualInflowsMinor).toBe(detailsSum);
    const detailKeys = ["ed", "ec", "ic", "id", "zd", "zc", "ad", "bc", // pieces represented in line actuals
      ...f.oneOffs.flatMap(o => o.pieces.map(p => p.key)),
      ...f.outsidePlan.filter(notInALine).map(e => e.piece.key), "pe", "pi"];
    expect(new Set(detailKeys).size).toBe(14);
    expect(detailKeys.sort()).toEqual(["ed", "ec", "ic", "id", "ef", "if", "zd", "zc", "rd", "rc", "ad", "bc", "pe", "pi"].sort());
  });

  it("AC51 retired without line includes flagged and pinned pieces once, excludes poza-planem retired categories", () => {
    const p = plan({ r: "wydatki", o: "poza_planem" }, { lines: [], categories: [{ id: "r", active: false }, { id: "o", active: false }] });
    const f = figures({ plan: p, rows: [row("f", "r", 10), row("p", "r", 20), row("o", "o", 30)],
      flags: [flag("f")], pins: [pin("p")] });
    expect(outsideKeys(f)).toEqual(["f", "p"]); // §4.8 says pieces of retired categories without a line, no pin exception.
    expect(f.oneOffs[0]).toMatchObject({ categoryId: "r", lineKey: null, netMinor: 10 });
    expect(f.actualExpensesMinor).toBe(30);
  });

  it("AC52 counts only counted uncategorised pieces of the asked month, not money or all rows", () => {
    const rows = [row("u1", null, 0), row("u2", null, 90, "CRDT"), row("known", "expense", 55),
      row("excluded", null, 100, "DBIT", { excludedFromTotals: true }), row("paired", null, 100, "DBIT", { paired: true }),
      row("prior", null, 100, "DBIT", { resolvedDate: "2027-05-31" }), row("next", null, 100, "DBIT", { resolvedDate: "2027-07-01" })];
    const v = budgetMonthView({ plan: plan(), month: 6, rows, pins: [], flags: [] });
    expect(v.uncategorisedCount).toBe(2);
    expect(figures({ rows }).actualExpensesMinor).toBe(55);
  });

  it("AC16/AC49/AC52 empty input produces zero actuals, no phantom outside/one-off rows and no uncategorised pieces", () => {
    expect(budgetMonthView({ plan: plan({}, { lines: [] }), month: 6, rows: [], pins: [], flags: [] }))
      .toEqual({ year: 2027, month: 6, uncategorisedCount: 0, figures: { plannedExpensesMinor: 0, plannedInflowsMinor: 0,
        actualExpensesMinor: 0, actualInflowsMinor: 0, expenseLines: [], inflowLines: [], oneOffs: [], outsidePlan: [] } });
  });
});

describe("B5a adversarial contracts", () => {
  it("resolvedDate boundaries, all twelve months and supplied pending holds are respected", () => {
    // ListRow intentionally has no bank status. A hold supplied by the loader counts as any row.
    const rows = [row("hold", "expense", 17, "DBIT", { resolvedDate: "2027-06-30" }),
      row("next", "expense", 19, "DBIT", { resolvedDate: "2027-07-01" }),
      row("previous-year", "expense", 1000, "DBIT", { resolvedDate: "2026-12-31" }),
      row("next-year", "expense", 2000, "DBIT", { resolvedDate: "2028-01-01" }),
      row("jan", "expense", 1, "DBIT", { resolvedDate: "2027-01-01" }),
      row("dec", "income", 12, "CRDT", { resolvedDate: "2027-12-31" })];
    const args = input(rows);
    expect(countedPieces(args, 2027, 6).map(p => p.key)).toEqual(["hold"]);
    expect(countedPiecesOfYear(args, 2027).map(ps => ps.map(p => p.key))).toEqual([
      ["jan"], [], [], [], [], ["hold"], ["next"], [], [], [], [], ["dec"],
    ]);
    const nets = baseNetsOfYear(args, 2027);
    expect(nets.map(n => n instanceof Map ? [...n.values()].map(v => v.netMinor) : n)).toEqual([
      [1], [], [], [], [], [17], [19], [], [], [], [], [12],
    ]);
    expect(figures({ rows }).actualExpensesMinor).toBe(17);
  });

  it.each(["plain", "pinned", "flagged", "uncategorised", "poza_planem"])("counted foreign %s row suppresses all figures, but preserves count", state => {
    const category = state === "uncategorised" ? null : state === "poza_planem" ? "outside" : "expense";
    const p = plan({ expense: "wydatki", outside: "poza_planem" });
    const rows = [row("foreign", category, 100, "DBIT", { currency: "EUR" })];
    const pins = state === "pinned" ? [pin("foreign")] : [], flags = state === "flagged" ? [flag("foreign")] : [];
    expect(budgetMonthView({ plan: p, month: 6, rows, pins, flags })).toEqual({ year: 2027, month: 6,
      uncategorisedCount: state === "uncategorised" ? 1 : 0, figures: { kind: "mixed-currencies" } });
    const pieces = countedPieces({ rows, pins, flags, sides: p.sides }, 2027, 6);
    expect(mixedCurrenciesOf(pieces)).toEqual({ kind: "mixed-currencies" });
    expect(baseNets(pieces)).toEqual({ kind: "mixed-currencies" });
  });

  it.each([{ excludedFromTotals: true }, { categoryIsOwnTransfer: true }, { paired: true }, { resolvedDate: "2027-07-01" }])
    ("outside-totals or next-month foreign rows do not suppress figures: %j", changes => {
      const rows = [row("plain", "expense", 100), row("foreign", "expense", 999, "DBIT", { currency: "EUR", ...changes })];
      expect(figures({ rows }).actualExpensesMinor).toBe(100);
      expect(countedPieces(input(rows), 2027, 6).map(p => p.key)).toEqual(["plain"]);
    });

  it("a split outside totals contributes no part, pin, flag or currency", () => {
    const rows = [row("split", "expense", 1000, "DBIT", { excludedFromTotals: true, currency: "EUR",
      extraParts: [{ categoryId: "income", amountMinor: 100 }] })];
    const f = figures({ rows, pins: [pin("split")], flags: [flag("split", "income")] });
    expect(f.actualExpensesMinor).toBe(0);
    expect(f.actualInflowsMinor).toBe(0);
    expect(f.oneOffs).toEqual([]);
    expect(f.outsidePlan).toEqual([]);
  });

  it("part identity is stable across amount/order changes; an unsplit recategorisation keeps its remainder pin", () => {
    const p = plan({ expense: "wydatki", income: "przychody", other: "wydatki" });
    for (const amount of [100, 700]) {
      const pieces = countedPieces({ rows: [row("s", "expense", 1000, "DBIT", {
        extraParts: [{ categoryId: "income", amountMinor: amount }, { categoryId: "other", amountMinor: 50 }] })],
        sides: p.sides, pins: [pin("s", "wydatek", "income")], flags: [flag("s")] }, 2027, 6);
      expect(pieces.find(p => p.key === "s:income")?.pin?.itemKind).toBe("wydatek");
      expect(pieces.find(p => p.key === "s")?.flagged).toBe(true);
    }
    expect(countedPieces(input([row("u", "income", 77)], [pin("u")]), 2027, 6)[0]?.pin?.itemKind).toBe("wydatek");
    expect(pieceKey("u", null)).toBe("u");
    expect(pieceKey("u", "income")).toBe("u:income");
  });

  it("duplicate pins or simultaneous pin/flag fail loudly, not double-count or silently choose one", () => {
    const rows = [row("x", "expense", 1)];
    expect(() => figures({ rows, pins: [pin("x"), pin("x", "wplyw")] })).toThrow(/pinned twice/);
    expect(() => figures({ rows, pins: [pin("x")], flags: [flag("x")] })).toThrow(/both pinned and flagged/);
    expect(() => figures({ rows, pins: [pin("x"), pin("x")] })).toThrow(/pinned twice/);
  });

  it("duplicate flags collapse to one piece; unknown marks do not create actuals", () => {
    const f = figures({ rows: [row("x", "expense", 7)], flags: [flag("x"), flag("x"), flag("missing")], pins: [pin("gone")] });
    expect(f.actualExpensesMinor).toBe(7);
    expect(outsideKeys(f)).toEqual(["x"]);
    expect(f.oneOffs[0]?.pieces).toHaveLength(1);
  });

  it.each([-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])("transaction amount %s is still refused after signed-line relaxation", amount => {
    expect(() => figures({ rows: [row("invalid", "expense", amount)] })).toThrow(/amount/);
  });

  it.each([0.5, NaN, Infinity, -Infinity, Number.MAX_SAFE_INTEGER + 1, -Number.MAX_SAFE_INTEGER - 1])
    ("fractional/nonfinite/unsafe line amount or refund %s remains refused", value => {
      expect(() => figures({ plan: plan(undefined, { lines: [line("expense", value)] }) })).toThrow(/integer/);
      expect(() => figures({ plan: plan(undefined, { lines: [line("expense", 0, value)] }) })).toThrow(/integer/);
    });

  it.each([-999999999999999, 0, 999999999999999])("B1 boundary line amount/refund %s is exact, with no positivity gate", value => {
    const f = figures({ plan: plan(undefined, { lines: [line("expense", value, value), line("income", value)] }) });
    expect(f.plannedExpensesMinor).toBe(0);
    expect(f.plannedInflowsMinor).toBe(value);
  });

  it("netOn allows negative and balanced nets in side orientation, and zero is not negative zero", () => {
    const pieces = countedPieces(input([row("d", "expense", 5), row("c", "expense", 12, "CRDT")]), 2027, 6);
    expect(netOn("wydatki", pieces)).toBe(-7);
    expect(netOn("przychody", pieces)).toBe(7);
    expect(netOn("wydatki", [])).toBe(0);
    expect(netOn("przychody", [])).toBe(0);
  });

  // An independent truth table: amount controls only the zero-line DBIT placement;
  // direction is inverted for expenses, and a pin overrides the category side.
  for (const side of ["wydatki", "przychody", "poza_planem"] satisfies Side[]) {
    for (const direction of ["DBIT", "CRDT"] as const) {
      for (const mark of ["none", "expense-pin", "income-pin"] as const) {
        it(`AC49/AC50 truth table ${side}/${direction}/${mark}`, () => {
          const p = plan({ c: side });
          const f = figures({ plan: p, rows: [row("x", "c", 23, direction)],
            pins: mark === "none" ? [] : [pin("x", mark === "expense-pin" ? "wydatek" : "wplyw")] });
          const expense = mark === "expense-pin" || (mark === "none" && side === "wydatki");
          const income = mark === "income-pin" || (mark === "none" && side === "przychody");
          expect(f.actualExpensesMinor).toBe(expense ? (direction === "DBIT" ? 23 : -23) : 0);
          expect(f.actualInflowsMinor).toBe(income ? (direction === "CRDT" ? 23 : -23) : 0);
        });
      }
    }
  }
});
