/**
 * #232 verifier — twin card holds pair with their twin bookings.
 *
 * Criteria are quoted from `.ai/work/43-twin-holds-232.md` (T1–T4; T5 is
 * `tests/holds-db/twin-holds-232-sync.test.ts`, T6 is a read):
 *
 * - Terms: "a candidate pair is exactly today's `isCandidatePair` (key + 0–3-day window + #101's no counterparty
 *   number). A component is a connected set of holds and booked rows in the graph whose edges are candidate pairs,
 *   within one call's `holds` and `booked`."
 * - T1: "A component with k ≥ 2 holds and k booked rows pairs all k, when all of: every hold is a candidate of every
 *   booked row in it (complete); every row in it — holds and booked alike — has the same non-null, non-blank
 *   `merchant_key`; every booked row in it is `eligibleForPairing`. Order: holds by `transactionDateResolved`, then
 *   `id`; booked rows by `bookingDate`, then `id`; the i-th hold pairs with the i-th booked row."
 * - T2: "Unequal counts (2 holds / 1 booked, 1 hold / 2 booked, 3 / 2), a component that is not complete, two
 *   different merchant keys, one null or blank merchant key, or any booked row in it not `eligibleForPairing` → the
 *   component yields no match (today's AC5 behaviour)."
 * - T3: "A component of one hold and one booked row behaves exactly as now."
 * - T4: "After a crash between the two `pair_hold` calls of a twin pair, the next run's pools hold one hold and one
 *   booked row of that component; it pairs them (by T3). Show it with the pure function."
 *
 * Every id, key, amount and date below is invented.
 */
import { describe, expect, it } from "vitest";

import {
  matchHoldsToBookedRows,
  type BookedCandidate,
  type HoldCandidate,
  type HoldMatch,
} from "../../supabase/functions/_shared/holds/match.ts";

const KEY = "invented-bakery";
const D = "2026-06-10";

function plus(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

function H(id: string, date: string, over: Partial<HoldCandidate> = {}): HoldCandidate {
  return {
    id, accountId: "acc-1", direction: "DBIT", currency: "PLN", amountMinor: 1_750,
    merchantKey: KEY, transactionDateResolved: date, ...over,
  };
}

function B(id: string, bookingDate: string, over: Partial<BookedCandidate> = {}): BookedCandidate {
  return {
    id, accountId: "acc-1", direction: "DBIT", currency: "PLN", amountMinor: 1_750,
    merchantKey: KEY, bookingDate, counterpartyNumber: null, eligibleForPairing: true, ...over,
  };
}

function sorted(matches: HoldMatch[]): HoldMatch[] {
  return [...matches].sort((a, b) => (a.holdId < b.holdId ? -1 : a.holdId > b.holdId ? 1 : a.bookedId < b.bookedId ? -1 : 1));
}

function permutations<T>(xs: readonly T[]): T[][] {
  if (xs.length <= 1) return [[...xs]];
  return xs.flatMap((x, i) => permutations([...xs.slice(0, i), ...xs.slice(i + 1)]).map((rest) => [x, ...rest]));
}

/** Every input order of both arrays gives the same set of pairs. */
function expectInAnyOrder(holds: HoldCandidate[], booked: BookedCandidate[], expected: HoldMatch[]): void {
  for (const hs of permutations(holds)) {
    for (const bs of permutations(booked)) {
      expect(sorted(matchHoldsToBookedRows(hs, bs)), `holds ${hs.map((h) => h.id)} booked ${bs.map((b) => b.id)}`)
        .toEqual(sorted(expected));
    }
  }
}

describe("T1 — twins pair, i-th hold with i-th booked row", () => {
  it("k = 2, same day (the 2026-11-06 shape): both pair, by id on each side, in any input order", () => {
    const holds = [H("h-2", D), H("h-1", D)];
    const booked = [B("b-2", D), B("b-1", D)];
    expectInAnyOrder(holds, booked, [{ holdId: "h-1", bookedId: "b-1" }, { holdId: "h-2", bookedId: "b-2" }]);
  });

  it("k = 3, same day: all three pair, by id, in any input order", () => {
    const holds = [H("h-c", D), H("h-a", D), H("h-b", D)];
    const booked = [B("b-b", plus(D, 1)), B("b-c", plus(D, 1)), B("b-a", plus(D, 1))];
    expectInAnyOrder(holds, booked, [
      { holdId: "h-a", bookedId: "b-a" }, { holdId: "h-b", bookedId: "b-b" }, { holdId: "h-c", bookedId: "b-c" },
    ]);
  });

  it("holds on different purchase days: ordered by date first, not by id", () => {
    // By date: holds [h-z (D), h-a (D+1)], booked [b-a (D+1), b-z (D+2)] → h-z↔b-a, h-a↔b-z.
    // By id only it would be h-a↔b-a, h-z↔b-z. Every hold is a candidate of every booked row (gaps 1, 2, 0, 1).
    const holds = [H("h-a", plus(D, 1)), H("h-z", D)];
    const booked = [B("b-z", plus(D, 2)), B("b-a", plus(D, 1))];
    expectInAnyOrder(holds, booked, [{ holdId: "h-z", bookedId: "b-a" }, { holdId: "h-a", bookedId: "b-z" }]);
  });

  it("booked rows on different booking days with holds of one day: booked by date first, holds by id", () => {
    // Holds tie on date → by id [h-1, h-2]; booked by date [b-9 (D+1), b-0 (D+3)].
    const holds = [H("h-2", D), H("h-1", D)];
    const booked = [B("b-0", plus(D, 3)), B("b-9", plus(D, 1))];
    expectInAnyOrder(holds, booked, [{ holdId: "h-1", bookedId: "b-9" }, { holdId: "h-2", bookedId: "b-0" }]);
  });

  it("k = 3 over mixed days (date, then id, on both sides)", () => {
    // holds: h-y (D), h-b (D+1), h-a (D+1) → [h-y, h-a, h-b]; booked: b-c (D+1), b-b (D+2), b-a (D+3) → [b-c, b-b, b-a].
    // Gaps all within 0..3: D→D+1..D+3 and D+1→D+1..D+3.
    const holds = [H("h-a", plus(D, 1)), H("h-y", D), H("h-b", plus(D, 1))];
    const booked = [B("b-a", plus(D, 3)), B("b-b", plus(D, 2)), B("b-c", plus(D, 1))];
    expectInAnyOrder(holds, booked, [
      { holdId: "h-y", bookedId: "b-c" }, { holdId: "h-a", bookedId: "b-b" }, { holdId: "h-b", bookedId: "b-a" },
    ]);
  });

  it("works on uuid-shaped ids and an expired hold alongside a pending one (the matcher sees no state)", () => {
    const h1 = H("0b6f4a52-0000-4000-8000-000000000001", D);
    const h2 = H("0b6f4a52-0000-4000-8000-00000000000a", D); // the caller may pass an expired hold; same shape
    const b1 = B("f0000000-0000-4000-8000-000000000002", plus(D, 2));
    const b2 = B("f0000000-0000-4000-8000-000000000003", plus(D, 2));
    expectInAnyOrder([h1, h2], [b1, b2], [{ holdId: h1.id, bookedId: b1.id }, { holdId: h2.id, bookedId: b2.id }]);
  });

  it("k = 4 pairs all four, and no hold or booked row appears twice", () => {
    const holds = ["h4", "h2", "h3", "h1"].map((id) => H(id, D));
    const booked = ["b3", "b1", "b4", "b2"].map((id) => B(id, D));
    const result = matchHoldsToBookedRows(holds, booked);
    expect(sorted(result)).toEqual([1, 2, 3, 4].map((i) => ({ holdId: `h${i}`, bookedId: `b${i}` })));
    expect(new Set(result.map((m) => m.holdId)).size).toBe(4);
    expect(new Set(result.map((m) => m.bookedId)).size).toBe(4);
  });

  it("a twin pair of credits (refunds) pairs too: direction is only part of the key", () => {
    const holds = [H("h-2", D, { direction: "CRDT" }), H("h-1", D, { direction: "CRDT" })];
    const booked = [B("b-2", D, { direction: "CRDT" }), B("b-1", D, { direction: "CRDT" })];
    expectInAnyOrder(holds, booked, [{ holdId: "h-1", bookedId: "b-1" }, { holdId: "h-2", bookedId: "b-2" }]);
  });

  it("does not mutate its inputs while sorting a twin component", () => {
    const holds = [H("h-2", D), H("h-1", D)];
    const booked = [B("b-2", D), B("b-1", D)];
    const before = JSON.stringify([holds, booked]);
    matchHoldsToBookedRows(holds, booked);
    expect(JSON.stringify([holds, booked])).toBe(before);
  });
});

describe("T2 — anything else pairs nothing new (the whole component, never a part)", () => {
  it.each([
    ["2 holds / 1 booked", 2, 1],
    ["1 hold / 2 booked", 1, 2],
    ["3 holds / 2 booked", 3, 2],
    ["2 holds / 3 booked", 2, 3],
  ])("unequal counts: %s, one shared key, all eligible → nothing", (_label, nh, nb) => {
    const holds = Array.from({ length: nh }, (_, i) => H(`h${i}`, D));
    const booked = Array.from({ length: nb }, (_, i) => B(`b${i}`, plus(D, 1)));
    expectInAnyOrder(holds, booked, []);
  });

  it("an incomplete chain h1–b1–h2–b2 (h1 not a candidate of b2, 4 days apart) → nothing, not h2↔b2", () => {
    // h1 D: b1 (D+2) yes, b2 (D+4) no. h2 D+2: b1 yes (0), b2 yes (2).
    const holds = [H("h1", D), H("h2", plus(D, 2))];
    const booked = [B("b1", plus(D, 2)), B("b2", plus(D, 4))];
    expectInAnyOrder(holds, booked, []);
  });

  it("incomplete because a booking is dated before one hold → nothing (even though one perfect matching exists)", () => {
    // h1 D: b1 (D) and b2 (D+1). h2 D+1: b2 only (b1 is a day before it).
    const holds = [H("h1", D), H("h2", plus(D, 1))];
    const booked = [B("b1", D), B("b2", plus(D, 1))];
    expectInAnyOrder(holds, booked, []);
  });

  it("unequal counts where every hold has exactly 2 candidates (chain h1–{b1,b2}, h2–{b2,b3}) → nothing", () => {
    // h1 D: b1 (D), b2 (D+2); b3 (D+4) is out. h2 D+2: b2 (D+2), b3 (D+4); b1 is before it.
    const holds = [H("h1", D), H("h2", plus(D, 2))];
    const booked = [B("b1", D), B("b2", plus(D, 2)), B("b3", plus(D, 4))];
    expectInAnyOrder(holds, booked, []);
  });

  it("incomplete 3/3 (one missing edge) → nothing", () => {
    // h3 at D+3 is not a candidate of b1 at D+2 (booked before the hold); every other edge exists.
    const holds = [H("h1", D), H("h2", D), H("h3", plus(D, 3))];
    const booked = [B("b1", plus(D, 2)), B("b2", plus(D, 3)), B("b3", plus(D, 3))];
    expectInAnyOrder(holds, booked, []);
  });

  it.each([
    ["a hold", "hold"],
    ["a booked row", "booked"],
  ])("two different merchant keys (on %s) → nothing", (_label, where) => {
    const holds = [H("h1", D), H("h2", D, where === "hold" ? { merchantKey: "invented-other" } : {})];
    const booked = [B("b1", D), B("b2", D, where === "booked" ? { merchantKey: "invented-other" } : {})];
    expectInAnyOrder(holds, booked, []);
  });

  it("two keys split evenly (holds one key, booked another) → nothing", () => {
    const holds = [H("h1", D, { merchantKey: "invented-a" }), H("h2", D, { merchantKey: "invented-a" })];
    const booked = [B("b1", D, { merchantKey: "invented-b" }), B("b2", D, { merchantKey: "invented-b" })];
    expectInAnyOrder(holds, booked, []);
  });

  it("keys differing only by surrounding whitespace or case are not 'the same' → nothing", () => {
    // Ambiguity noted in the verdict: "same" is read as string equality; normalisation is the writer's job.
    expectInAnyOrder([H("h1", D), H("h2", D, { merchantKey: `${KEY} ` })], [B("b1", D), B("b2", D)], []);
    expectInAnyOrder([H("h1", D), H("h2", D)], [B("b1", D), B("b2", D, { merchantKey: KEY.toUpperCase() })], []);
  });

  it.each([null, "", " ", "\t\n "])("one %j merchant key on a hold → nothing", (bad) => {
    expectInAnyOrder([H("h1", D), H("h2", D, { merchantKey: bad })], [B("b1", D), B("b2", D)], []);
  });

  it.each([null, "", " ", "\t\n "])("one %j merchant key on a booked row → nothing", (bad) => {
    expectInAnyOrder([H("h1", D), H("h2", D)], [B("b1", D), B("b2", D, { merchantKey: bad })], []);
  });

  it.each([null, "", "   "])("every row %j (all 'the same' but null/blank) → nothing", (bad) => {
    expectInAnyOrder([H("h1", D, { merchantKey: bad }), H("h2", D, { merchantKey: bad })],
      [B("b1", D, { merchantKey: bad }), B("b2", D, { merchantKey: bad })], []);
  });

  it("one booked row not eligibleForPairing → nothing, the eligible one included", () => {
    expectInAnyOrder([H("h1", D), H("h2", D)], [B("b1", D), B("b2", D, { eligibleForPairing: false })], []);
    expectInAnyOrder([H("h1", D), H("h2", D)], [B("b1", D, { eligibleForPairing: false }), B("b2", D)], []);
  });

  it("3/3 with one ineligible booked row → nothing (not 2 of 3)", () => {
    expectInAnyOrder([H("h1", D), H("h2", D), H("h3", D)],
      [B("b1", D), B("b2", D, { eligibleForPairing: false }), B("b3", D)], []);
  });

  it("an ineligible booked row is not dropped to leave a 'complete' 2/2 → nothing", () => {
    expectInAnyOrder([H("h1", D), H("h2", D)],
      [B("b1", D), B("b2", D), B("b-old", D, { eligibleForPairing: false })], []);
  });

  it("a mismatched-key booked row is not dropped to leave a 'complete' 2/2 → nothing", () => {
    expectInAnyOrder([H("h1", D), H("h2", D)],
      [B("b1", D), B("b2", D), B("b-other", D, { merchantKey: "invented-other" })], []);
  });

  it("a null-key booked row is not dropped to leave a 'complete' 2/2 → nothing", () => {
    expectInAnyOrder([H("h1", D), H("h2", D)], [B("b1", D), B("b2", D), B("b-null", D, { merchantKey: null })], []);
  });

  it("a mismatched-key or null-key hold is not dropped to leave a 'complete' 2/2 → nothing", () => {
    expectInAnyOrder([H("h1", D), H("h2", D), H("h-other", D, { merchantKey: "invented-other" })],
      [B("b1", D), B("b2", D)], []);
    expectInAnyOrder([H("h1", D), H("h2", D), H("h-null", D, { merchantKey: null })], [B("b1", D), B("b2", D)], []);
  });

  it("a same-key booking 4 days after its hold makes the group incomplete → nothing", () => {
    // h1 D, h2 D+1; b1 D+1, b2 D+4: h1↔b2 is 4 days (no edge), h2↔b2 is 3 (edge).
    expectInAnyOrder([H("h1", D), H("h2", plus(D, 1))], [B("b1", plus(D, 1)), B("b2", plus(D, 4))], []);
  });
});

describe("T3 — today's 1:1 rule unchanged, with no merchant-key condition", () => {
  it.each([
    ["both null", null, null],
    ["different keys", "invented-a", "invented-b"],
    ["hold null, booked keyed", null, KEY],
    ["hold keyed, booked blank", KEY, "  "],
    ["both blank", "", ""],
    ["same key", KEY, KEY],
  ])("one hold, one booked row, keys %s → pairs", (_label, hk, bk) => {
    expect(matchHoldsToBookedRows([H("h", D, { merchantKey: hk })], [B("b", plus(D, 1), { merchantKey: bk })]))
      .toEqual([{ holdId: "h", bookedId: "b" }]);
  });

  it("one hold, one ineligible booked row → nothing, whatever the keys", () => {
    expect(matchHoldsToBookedRows([H("h", D)], [B("b", D, { eligibleForPairing: false })])).toEqual([]);
    expect(matchHoldsToBookedRows([H("h", D, { merchantKey: null })],
      [B("b", D, { eligibleForPairing: false, merchantKey: null })])).toEqual([]);
  });

  it("#101: a transfer (counterparty number) with the same key, amount and day neither joins nor blocks a 1:1", () => {
    const transfer = B("t", D, { counterpartyNumber: "00 invented 1234" });
    expect(matchHoldsToBookedRows([H("h", D)], [transfer, B("b", D)])).toEqual([{ holdId: "h", bookedId: "b" }]);
    expect(matchHoldsToBookedRows([H("h", D)], [transfer])).toEqual([]);
  });

  it("#101: transfers neither join nor block a twin component, and never receive a pair", () => {
    const transfers = [B("t1", D, { counterpartyNumber: "invented-1" }), B("t2", D, { counterpartyNumber: "invented-2" })];
    expectInAnyOrder([H("h2", D), H("h1", D)], [B("b2", D), transfers[0]!, B("b1", D), transfers[1]!],
      [{ holdId: "h1", bookedId: "b1" }, { holdId: "h2", bookedId: "b2" }]);
  });

  it("#101: a transfer does not turn a 2/1 into a 'complete' 2/2", () => {
    expectInAnyOrder([H("h1", D), H("h2", D)], [B("b1", D), B("t", D, { counterpartyNumber: "invented" })], []);
  });

  it("returns 1:1 matches in `holds` order, as before", () => {
    const holds = [H("h-z", D, { amountMinor: 1 }), H("h-a", D, { amountMinor: 2 })];
    const booked = [B("b-a", D, { amountMinor: 2 }), B("b-z", D, { amountMinor: 1 })];
    expect(matchHoldsToBookedRows(holds, booked)).toEqual([
      { holdId: "h-z", bookedId: "b-z" }, { holdId: "h-a", bookedId: "b-a" },
    ]);
  });
});

describe("adversarial — several components in one call", () => {
  it("two independent twin groups on one account (different amounts) each pair within themselves", () => {
    const holds = [H("x2", D, { amountMinor: 900 }), H("y1", D), H("x1", D, { amountMinor: 900 }), H("y2", D)];
    const booked = [B("by2", D), B("bx1", D, { amountMinor: 900 }), B("by1", D), B("bx2", D, { amountMinor: 900 })];
    expect(sorted(matchHoldsToBookedRows(holds, booked))).toEqual(sorted([
      { holdId: "x1", bookedId: "bx1" }, { holdId: "x2", bookedId: "bx2" },
      { holdId: "y1", bookedId: "by1" }, { holdId: "y2", bookedId: "by2" },
    ]));
  });

  it("a twin group plus an unrelated 1:1 pair (null keys) in the same call", () => {
    const holds = [H("solo", D, { amountMinor: 333, merchantKey: null }), H("t2", D), H("t1", D)];
    const booked = [B("t-b1", D), B("solo-b", plus(D, 2), { amountMinor: 333, merchantKey: null }), B("t-b2", D)];
    expectInAnyOrder(holds, booked, [
      { holdId: "solo", bookedId: "solo-b" }, { holdId: "t1", bookedId: "t-b1" }, { holdId: "t2", bookedId: "t-b2" },
    ]);
  });

  it("a failed twin group does not stop a separate 1:1 or twin group in the same call", () => {
    const holds = [H("bad1", D, { amountMinor: 5 }), H("bad2", D, { amountMinor: 5 }), H("ok1", D), H("ok2", D),
      H("solo", D, { amountMinor: 7 })];
    const booked = [B("bad-b", D, { amountMinor: 5 }), B("ok-b2", D), B("ok-b1", D), B("solo-b", D, { amountMinor: 7 })];
    expect(sorted(matchHoldsToBookedRows(holds, booked))).toEqual(sorted([
      { holdId: "ok1", bookedId: "ok-b1" }, { holdId: "ok2", bookedId: "ok-b2" }, { holdId: "solo", bookedId: "solo-b" },
    ]));
  });

  it("another account's same-key bookings are never candidates: twins pair per account only", () => {
    const holds = [H("a-h1", D), H("a-h2", D), H("c-h1", D, { accountId: "acc-2" }), H("c-h2", D, { accountId: "acc-2" })];
    const booked = [B("c-b1", D, { accountId: "acc-2" }), B("a-b2", D), B("c-b2", D, { accountId: "acc-2" }), B("a-b1", D)];
    expect(sorted(matchHoldsToBookedRows(holds, booked))).toEqual(sorted([
      { holdId: "a-h1", bookedId: "a-b1" }, { holdId: "a-h2", bookedId: "a-b2" },
      { holdId: "c-h1", bookedId: "c-b1" }, { holdId: "c-h2", bookedId: "c-b2" },
    ]));
    // Holds on one account, bookings on another: nothing.
    expect(matchHoldsToBookedRows([H("h1", D), H("h2", D)],
      [B("b1", D, { accountId: "acc-2" }), B("b2", D, { accountId: "acc-2" })])).toEqual([]);
  });

  it("a 2/2 on one account does not become 2/3 because of a same-key booking on another account", () => {
    expectInAnyOrder([H("h1", D), H("h2", D)], [B("b1", D), B("b2", D), B("elsewhere", D, { accountId: "acc-2" })],
      [{ holdId: "h1", bookedId: "b1" }, { holdId: "h2", bookedId: "b2" }]);
  });
});

describe("T4 — resumable after a crash between the pair_hold calls (AC10)", () => {
  function requery(holds: HoldCandidate[], booked: BookedCandidate[], applied: HoldMatch[]) {
    const h = new Set(applied.map((m) => m.holdId));
    const b = new Set(applied.map((m) => m.bookedId));
    return { holds: holds.filter((x) => !h.has(x.id)), booked: booked.filter((x) => !b.has(x.id)) };
  }

  it("k = 2: after only one pair was applied, the next call pairs the other (by T3), whichever was applied", () => {
    const holds = [H("h-2", D), H("h-1", D)];
    const booked = [B("b-2", D), B("b-1", D)];
    const first = matchHoldsToBookedRows(holds, booked);
    expect(first).toHaveLength(2);
    for (const applied of first) {
      const next = requery(holds, booked, [applied]);
      expect(next.holds).toHaveLength(1);
      expect(next.booked).toHaveLength(1);
      expect(matchHoldsToBookedRows(next.holds, next.booked)).toEqual(first.filter((m) => m !== applied));
    }
  });

  it("k = 2 with null keys on the leftover pair still pairs (the 1:1 rule has no merchant gate)", () => {
    // The production shape after a crash: one hold and one booked row left; their keys play no part.
    expect(matchHoldsToBookedRows([H("h-2", D, { merchantKey: null })], [B("b-2", D, { merchantKey: "x" })]))
      .toEqual([{ holdId: "h-2", bookedId: "b-2" }]);
  });

  it("k = 3 over mixed days: after any subset was applied, the next call yields exactly the outstanding pairs", () => {
    const holds = [H("h-a", plus(D, 1)), H("h-y", D), H("h-b", plus(D, 1))];
    const booked = [B("b-a", plus(D, 3)), B("b-b", plus(D, 2)), B("b-c", plus(D, 1))];
    const first = matchHoldsToBookedRows(holds, booked);
    expect(first).toHaveLength(3);
    for (let mask = 0; mask < 8; mask++) {
      const applied = first.filter((_, i) => (mask >> i) & 1);
      const next = requery(holds, booked, applied);
      expect(sorted(matchHoldsToBookedRows(next.holds, next.booked)), `mask ${mask}`)
        .toEqual(sorted(first.filter((m) => !applied.includes(m))));
    }
  });

  it("a re-run on unchanged pools yields the same pairs, in any input order", () => {
    const holds = [H("h-a", plus(D, 1)), H("h-y", D), H("h-b", plus(D, 1))];
    const booked = [B("b-a", plus(D, 3)), B("b-b", plus(D, 2)), B("b-c", plus(D, 1))];
    const first = matchHoldsToBookedRows(holds, booked);
    expect(matchHoldsToBookedRows(holds, booked)).toEqual(first);
    expectInAnyOrder(holds, booked, first);
  });
});

/**
 * An oracle written from the task file's words alone (Terms, T1, T2, T3), not from match.ts: candidate pair =
 * account, direction, currency, amount, booked 0–3 days on/after the hold, booked row without a non-blank
 * counterparty number; components by union-find; 1/1 → pair if eligible; k/k (k ≥ 2), complete, one non-blank key
 * on every row, all eligible → sort and zip; anything else → nothing.
 */
const oracleStats = { twinPairs: 0, rejectedMulti: 0 };

function oracle(holds: HoldCandidate[], booked: BookedCandidate[]): HoldMatch[] {
  const days = (a: string, b: string) => (Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000;
  const cand = (h: HoldCandidate, b: BookedCandidate) =>
    !(b.counterpartyNumber !== null && b.counterpartyNumber.trim() !== "") &&
    h.accountId === b.accountId && h.direction === b.direction && h.currency === b.currency &&
    h.amountMinor === b.amountMinor && days(h.transactionDateResolved, b.bookingDate) >= 0 &&
    days(h.transactionDateResolved, b.bookingDate) <= 3;
  const nodes = [...holds.map((h) => `h:${h.id}`), ...booked.map((b) => `b:${b.id}`)];
  const parent = new Map(nodes.map((n) => [n, n]));
  const find = (n: string): string => (parent.get(n) === n ? n : find(parent.get(n)!));
  for (const h of holds) for (const b of booked) if (cand(h, b)) parent.set(find(`h:${h.id}`), find(`b:${b.id}`));
  const groups = new Map<string, { hs: HoldCandidate[]; bs: BookedCandidate[] }>();
  for (const h of holds) {
    const g = groups.get(find(`h:${h.id}`)) ?? { hs: [], bs: [] };
    g.hs.push(h);
    groups.set(find(`h:${h.id}`), g);
  }
  for (const b of booked) {
    const g = groups.get(find(`b:${b.id}`)) ?? { hs: [], bs: [] };
    g.bs.push(b);
    groups.set(find(`b:${b.id}`), g);
  }
  const out: HoldMatch[] = [];
  for (const { hs, bs } of groups.values()) {
    if (hs.length === 1 && bs.length === 1) {
      if (bs[0]!.eligibleForPairing) out.push({ holdId: hs[0]!.id, bookedId: bs[0]!.id });
      continue;
    }
    if (hs.length + bs.length >= 3 && hs.length >= 1 && bs.length >= 1) oracleStats.rejectedMulti++;
    if (hs.length < 2 || hs.length !== bs.length) continue;
    if (!hs.every((h) => bs.every((b) => cand(h, b)))) continue;
    const key = hs[0]!.merchantKey;
    if (key === null || key.trim() === "") continue;
    if (![...hs, ...bs].every((r) => r.merchantKey === key)) continue;
    if (!bs.every((b) => b.eligibleForPairing)) continue;
    oracleStats.rejectedMulti--;
    oracleStats.twinPairs += hs.length;
    const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
    const sh = [...hs].sort((a, b) => cmp(a.transactionDateResolved, b.transactionDateResolved) || cmp(a.id, b.id));
    const sb = [...bs].sort((a, b) => cmp(a.bookingDate, b.bookingDate) || cmp(a.id, b.id));
    sh.forEach((h, i) => out.push({ holdId: h.id, bookedId: sb[i]!.id }));
  }
  return out;
}

function prng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1_664_525 + 1_013_904_223) >>> 0;
    return s / 2 ** 32;
  };
}

function shuffle<T>(xs: T[], rand: () => number): T[] {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j] as T, a[i] as T];
  }
  return a;
}

describe("T1–T3 against a rule-derived oracle on random instances", () => {
  it("matches the oracle on 5000 small instances dense in twins, in any input order", () => {
    const rand = prng(232_2026);
    const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)] as T;
    let twinPairs = 0;
    let rejectedMultiGroups = 0;
    for (let i = 0; i < 5000; i++) {
      const base = pick(["2026-01-30", "2028-02-27", "2026-10-24", "2026-12-30"]);
      // Half the instances are dense (holds D..D+1, bookings D+1..D+3: every same-key pair is a candidate, so
      // complete components are common); half are wide (incomplete chains, gaps of -1 and 4+).
      const dense = rand() < 0.5;
      const nh = dense ? 2 + Math.floor(rand() * 3) : Math.floor(rand() * 6);
      const nb = dense ? (rand() < 0.7 ? nh : nh + pick([-1, 1])) : Math.floor(rand() * 6);
      const accounts = dense ? ["acc-1", "acc-1", "acc-1", "acc-1", "acc-1", "acc-1", "acc-1", "acc-1", "acc-2"]
        : ["acc-1", "acc-1", "acc-1", "acc-2"];
      const amounts = dense ? [100, 100, 100, 100, 100, 100, 100, 100, 250] : [100, 100, 100, 250];
      const holds: HoldCandidate[] = Array.from({ length: nh }, (_, j) => H(`h${j}`,
        plus(base, Math.floor(rand() * (dense ? 2 : 4))), {
          accountId: pick(accounts),
          amountMinor: pick(amounts),
          merchantKey: pick(dense ? [KEY, KEY, KEY, KEY, KEY, KEY, KEY, "invented-other", null, " "]
            : [KEY, KEY, KEY, KEY, "invented-other", null, " "]),
        }));
      const booked: BookedCandidate[] = Array.from({ length: nb }, (_, j) => B(`b${j}`,
        plus(base, dense ? 1 + Math.floor(rand() * 3) : Math.floor(rand() * 7) - 1), {
          accountId: pick(accounts),
          amountMinor: pick(amounts),
          merchantKey: pick(dense ? [KEY, KEY, KEY, KEY, KEY, KEY, KEY, "invented-other", null, ""]
            : [KEY, KEY, KEY, KEY, "invented-other", null, ""]),
          eligibleForPairing: rand() < (dense ? 0.95 : 0.85),
          counterpartyNumber: rand() < 0.1 ? "invented-iban" : null,
        }));
      oracleStats.twinPairs = 0;
      oracleStats.rejectedMulti = 0;
      const expected = sorted(oracle(holds, booked));
      twinPairs += oracleStats.twinPairs;
      rejectedMultiGroups += oracleStats.rejectedMulti;
      expect(sorted(matchHoldsToBookedRows(holds, booked)), `instance ${i}`).toEqual(expected);
      expect(sorted(matchHoldsToBookedRows(shuffle(holds, rand), shuffle(booked, rand))), `instance ${i} shuffled`)
        .toEqual(expected);
    }
    // The generator must exercise both the twin rule and its rejections.
    expect(twinPairs).toBeGreaterThan(200);
    expect(rejectedMultiGroups).toBeGreaterThan(300);
  });
});
