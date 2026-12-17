/**
 * #216 verifier — a property test against an oracle written from the amended spec's words
 * (.ai/specs/2026-10-19-budget-2027.md §4.4 line actual, §4.6, §4.8 actual expenses/inflows and
 * „Nieplanowane”, AC50, AC51, AC51a): for seeded random months of invented pieces (splits, pins of
 * either kind, flags, CRDT and DBIT, a zero-amount line, Drobne at 0, a retired category without a line,
 * a *poza planem* category, uncategorised rows), every line actual, Drobne member, the section's
 * membership and reasons, and both month totals equal the oracle's.
 *
 * (The file began as the verifier's mutation harness and keeps its name only because the verifier's
 * sandbox could not delete it; rename freely.)
 */
import { expect, it } from "vitest";
import { budgetMonthView, type MonthFigures } from "../../supabase/functions/_shared/budget/month.ts";
import type { Flag, Pin, Plan, Side } from "../../supabase/functions/_shared/budget/types.ts";
import type { ListRow } from "../../supabase/functions/_shared/transactions/filter.ts";
import { line, row } from "../budget-b5a/fixtures.ts";

function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SIDES: Record<string, Side> = { e: "wydatki", z: "wydatki", i: "przychody", a: "wydatki", b: "wydatki", r: "wydatki", o: "poza_planem" };
const MARKABLE = ["e", "z", "i", "a", "b"];
const DROBNE = ["a", "b"];

interface OraclePiece { key: string; categoryId: string | null; out: boolean; amount: number; pin: Pin["itemKind"] | null; flagged: boolean }

it.each(Array.from({ length: 40 }, (_, k) => k * 50 + 1))("oracle: seeds %i… (50 months each)", (first) => {
  for (let seed = first; seed < first + 50; seed++) {
    const r = rng(seed), pick = <T,>(xs: readonly T[]) => xs[Math.floor(r() * xs.length)]!;
    const amount: Record<string, number> = { e: pick([0, 5000, 100000]), z: pick([0, 0, 3000, -300]), i: pick([0, 200000]), drobne: pick([0, 2000]) };
    const plan: Plan = { year: 2027, sides: new Map(Object.entries(SIDES)),
      categories: Object.keys(SIDES).map(id => ({ id, active: id !== "r" })),
      lines: [line("e", amount.e), line("z", amount.z, pick([0, 1000])), line("i", amount.i), line(null, amount.drobne)],
      items: [], drobneMembers: DROBNE };

    const rows: ListRow[] = [], pins: Pin[] = [], flags: Flag[] = [], pieces: OraclePiece[] = [];
    for (let k = 0, n = Math.floor(r() * 14); k < n; k++) {
      const id = `t${k}`, cat = pick(["e", "z", "z", "i", "a", "b", "r", "o", null] as const);
      const total = 500 + Math.floor(r() * 9000), out = r() < 0.7;
      const part = cat !== null && r() < 0.2 ? { categoryId: pick(MARKABLE.filter(c => c !== cat)), amountMinor: 1 + Math.floor(r() * 400) } : null;
      rows.push(row(id, cat, total, out ? "DBIT" : "CRDT", part ? { extraParts: [part] } : {}));
      let pin: Pin["itemKind"] | null = null, flagged = false;
      if (cat !== null && MARKABLE.includes(cat)) {
        const m = r();
        if (m < 0.15) { pin = r() < 0.5 ? "wydatek" : "wplyw"; pins.push({ transactionId: id, part: null, itemId: "invented", itemKind: pin }); }
        else if (m < 0.3) { flagged = true; flags.push({ transactionId: id, part: null }); }
      }
      // §4.3: the remainder is the transaction less its parts; each part a piece of its own category.
      pieces.push({ key: id, categoryId: cat, out, amount: total - (part?.amountMinor ?? 0), pin, flagged });
      if (part) pieces.push({ key: `${id}:${part.categoryId}`, categoryId: part.categoryId, out, amount: part.amountMinor, pin: null, flagged: false });
    }

    // ---- the oracle, from the spec's words ----
    const lineAmount = (c: string) => (DROBNE.includes(c) ? amount.drobne : amount[c]);
    const net = (p: OraclePiece, side: "wydatki" | "przychody") => (p.out === (side === "wydatki") ? p.amount : -p.amount);
    const lineActual: Record<string, number> = { e: 0, z: 0, i: 0, a: 0, b: 0 };
    const listed: Record<string, string> = {};
    let expenses = 0, inflows = 0;
    for (const p of pieces) {
      if (p.categoryId === null) continue; // uncategorised: counted only in the count (AC52)
      const side = SIDES[p.categoryId]!;
      // §4.8: a pinned piece counts by its item's kind, whatever its category's side; otherwise by the side.
      const counted = p.pin === "wydatek" ? "wydatki" : p.pin === "wplyw" ? "przychody" : side === "poza_planem" ? null : side;
      if (counted === "wydatki") expenses += net(p, "wydatki");
      if (counted === "przychody") inflows += net(p, "przychody");
      if (side === "poza_planem") continue;
      // „Nieplanowane”: flagged Wydatki pieces; pieces of a retired category without a line; unpinned DBIT
      // pieces of a Wydatki line whose amount(m) is 0.
      if (p.flagged && side === "wydatki") listed[p.key] = "jednorazowy";
      else if (p.categoryId === "r") listed[p.key] = "kategoria_wycofana";
      else if (side === "wydatki" && p.pin === null && !p.flagged && p.out && lineAmount(p.categoryId) === 0) listed[p.key] = "linia_bez_kwoty";
      // §4.4: a line's actual = the base net of its categories (pinned pieces are not in the base net) minus its
      // flagged one-offs — pieces listed because the line plans 0 stay in it.
      if (p.categoryId !== "r" && p.pin === null && !p.flagged) lineActual[p.categoryId] = lineActual[p.categoryId]! + net(p, side);
    }

    const f = budgetMonthView({ plan, month: 6, rows, pins, flags }).figures as MonthFigures;
    const at = `seed ${seed}`;
    expect(Object.fromEntries([...f.expenseLines, ...f.inflowLines].map(l => [l.key, l.actualMinor])), at)
      .toEqual({ e: lineActual.e, z: lineActual.z, i: lineActual.i, drobne: lineActual.a! + lineActual.b! });
    expect(f.expenseLines.find(l => l.key === "drobne")!.members!.map(m => [m.categoryId, m.actualMinor]), at)
      .toEqual([["a", lineActual.a], ["b", lineActual.b]]);
    expect(Object.fromEntries(f.outsidePlan.map(e => [e.piece.key, e.reason])), at).toEqual(listed);
    expect(f.outsidePlan.length, at).toBe(Object.keys(listed).length); // each piece once
    expect(f.actualExpensesMinor, at).toBe(expenses);
    expect(f.actualInflowsMinor, at).toBe(inflows);
  }
});
