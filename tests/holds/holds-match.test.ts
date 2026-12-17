/**
 * Job 5 step 1.3 — the pure hold matcher, against
 * .ai/specs/2026-09-29-job5-see-it-at-once.md:
 *
 * - AC3: "WHEN a booked row inserted within the last 3 days has exactly one
 *   matching hold (pending, or expired within 3 days) on account, direction,
 *   currency, amount and the 0–3 day window, and that hold matches no other
 *   unpaired booked row, the system shall pair them."
 * - §4.1: "the hold dated 0–3 days before the booked row's `booking_date`.
 *   Uniqueness is mutual: exactly one candidate on each side."
 * - AC5: "IF a booked row or a hold has more than one candidate, THEN the
 *   system shall pair neither."
 * - AC10: "A crash between storing a booked row and pairing it shall be
 *   repaired by the next run within 3 days." S7: "Order-independent, and
 *   self-repairing after a crash."
 * - §8: "Two identical holds on one day — Neither pairs"; "Two booked rows
 *   compete for one hold — no pair"; "The amount changes on booking — No pair".
 *
 * The pools' scoping ("inserted within the last 3 days", "pending, or expired
 * within 3 days", "unpaired") is the caller's (step 1.4) and is expressed here
 * only through what is passed in and `eligibleForPairing`.
 *
 * Every id, amount and date below is invented.
 */
import { describe, expect, it } from "vitest";

import {
  matchHoldsToBookedRows,
  type BookedCandidate,
  type HoldCandidate,
  type HoldMatch,
} from "../../supabase/functions/_shared/holds/match.ts";

function hold(id: string, date: string, over: Partial<HoldCandidate> = {}): HoldCandidate {
  return {
    id,
    accountId: "acc-A",
    direction: "DBIT",
    currency: "PLN",
    amountMinor: 4_321,
    transactionDateResolved: date,
    merchantKey: null,
    ...over,
  };
}

function booked(id: string, bookingDate: string, over: Partial<BookedCandidate> = {}): BookedCandidate {
  return {
    id,
    accountId: "acc-A",
    direction: "DBIT",
    currency: "PLN",
    amountMinor: 4_321,
    bookingDate,
    eligibleForPairing: true,
    counterpartyNumber: null,
    merchantKey: null,
    ...over,
  };
}

function sorted(matches: HoldMatch[]): HoldMatch[] {
  return [...matches].sort((a, b) => (a.holdId + a.bookedId).localeCompare(b.holdId + b.bookedId));
}

describe("AC3 — the pairing key", () => {
  it("pairs one hold with one booked row that agree on account, direction, currency and amount", () => {
    expect(matchHoldsToBookedRows([hold("h1", "2026-05-10")], [booked("b1", "2026-05-11")])).toEqual([
      { holdId: "h1", bookedId: "b1" },
    ]);
  });

  it.each([
    ["account", { accountId: "acc-B" }],
    ["direction", { direction: "CRDT" as const }],
    ["currency", { currency: "EUR" }],
    ["amount (one grosz off)", { amountMinor: 4_322 }],
  ])("does not pair when the %s differs", (_label, diff) => {
    expect(
      matchHoldsToBookedRows([hold("h1", "2026-05-10")], [booked("b1", "2026-05-11", diff)]),
    ).toEqual([]);
  });

  it("§8: an amount that changes on booking (tip) is no pair", () => {
    expect(
      matchHoldsToBookedRows(
        [hold("h1", "2026-05-10", { amountMinor: 10_000 })],
        [booked("b1", "2026-05-10", { amountMinor: 11_000 })],
      ),
    ).toEqual([]);
  });

  it("pairs a credit hold with a credit booked row (direction is part of the key, not fixed to DBIT)", () => {
    expect(
      matchHoldsToBookedRows(
        [hold("h1", "2026-05-10", { direction: "CRDT" })],
        [booked("b1", "2026-05-12", { direction: "CRDT" })],
      ),
    ).toEqual([{ holdId: "h1", bookedId: "b1" }]);
  });

  it("a debit and a credit of the same amount on one day do not compete with each other", () => {
    const holds = [hold("h-d", "2026-05-10"), hold("h-c", "2026-05-10", { direction: "CRDT" })];
    const rows = [booked("b-d", "2026-05-11"), booked("b-c", "2026-05-11", { direction: "CRDT" })];
    expect(sorted(matchHoldsToBookedRows(holds, rows))).toEqual([
      { holdId: "h-c", bookedId: "b-c" },
      { holdId: "h-d", bookedId: "b-d" },
    ]);
  });
});

describe("AC3 — the 0–3 day window, measured against the booked row's booking_date, both ends inclusive", () => {
  const cases: Array<[string, string, string, boolean]> = [
    // label, hold date, booking date, pairs?
    ["same day (0)", "2026-05-10", "2026-05-10", true],
    ["1 day later", "2026-05-10", "2026-05-11", true],
    ["2 days later", "2026-05-10", "2026-05-12", true],
    ["3 days later (upper end)", "2026-05-10", "2026-05-13", true],
    ["4 days later", "2026-05-10", "2026-05-14", false],
    ["booked 1 day BEFORE the hold", "2026-05-10", "2026-05-09", false],
    ["booked 3 days before the hold", "2026-05-13", "2026-05-10", false],
    // month ends
    ["Jan 31 → Feb 3 (3)", "2026-01-31", "2026-02-03", true],
    ["Jan 30 → Feb 3 (4)", "2026-01-30", "2026-02-03", false],
    ["Apr 28 → May 1 (3, 30-day month)", "2026-04-28", "2026-05-01", true],
    ["Apr 27 → May 1 (4, 30-day month)", "2026-04-27", "2026-05-01", false],
    ["Dec 29 → Jan 1 across the year (3)", "2026-12-29", "2027-01-01", true],
    ["Dec 28 → Jan 1 across the year (4)", "2026-12-28", "2027-01-01", false],
    // February, non-leap and leap
    ["non-leap Feb 26 → Mar 1 (3)", "2027-02-26", "2027-03-01", true],
    ["non-leap Feb 25 → Mar 1 (4)", "2027-02-25", "2027-03-01", false],
    ["leap Feb 27 → Mar 1 (3, via Feb 29)", "2028-02-27", "2028-03-01", true],
    ["leap Feb 26 → Mar 1 (4, via Feb 29)", "2028-02-26", "2028-03-01", false],
    ["leap day hold → Mar 3 (3)", "2028-02-29", "2028-03-03", true],
    ["leap day hold → Mar 4 (4)", "2028-02-29", "2028-03-04", false],
    ["Feb 28 → leap day (1)", "2028-02-28", "2028-02-29", true],
    // DST weekends in Poland: 2026-10-25 (25-hour day), 2027-03-28 (23-hour day)
    ["autumn DST: Oct 23 → Oct 26 (3)", "2026-10-23", "2026-10-26", true],
    ["autumn DST: Oct 22 → Oct 26 (4)", "2026-10-22", "2026-10-26", false],
    ["autumn DST: Oct 24 → Oct 25 (1)", "2026-10-24", "2026-10-25", true],
    ["spring DST: Mar 26 → Mar 29 (3)", "2027-03-26", "2027-03-29", true],
    ["spring DST: Mar 25 → Mar 29 (4)", "2027-03-25", "2027-03-29", false],
    ["spring DST: Mar 28 → Mar 28 (0)", "2027-03-28", "2027-03-28", true],
  ];

  it.each(cases)("%s", (_label, holdDate, bookingDate, pairs) => {
    const result = matchHoldsToBookedRows([hold("h1", holdDate)], [booked("b1", bookingDate)]);
    expect(result).toEqual(pairs ? [{ holdId: "h1", bookedId: "b1" }] : []);
  });

  it("only the booked row's booking_date is the measure: a booked row with a far-off date elsewhere is irrelevant", () => {
    // The BookedCandidate has no other date field; this guards that the window
    // is not inverted (hold after booking) on the 3-day edge.
    expect(matchHoldsToBookedRows([hold("h1", "2026-05-13")], [booked("b1", "2026-05-10")])).toEqual([]);
  });
});

describe("AC5 — mutual uniqueness, from both sides", () => {
  it("§8: two booked rows compete for one hold — no pair", () => {
    expect(
      matchHoldsToBookedRows(
        [hold("h1", "2026-05-10")],
        [booked("b1", "2026-05-10"), booked("b2", "2026-05-12")],
      ),
    ).toEqual([]);
  });

  it("§8: two identical holds on one day against one booked row — neither pairs", () => {
    expect(
      matchHoldsToBookedRows(
        [hold("h1", "2026-05-10"), hold("h2", "2026-05-10")],
        [booked("b1", "2026-05-11")],
      ),
    ).toEqual([]);
  });

  it("two identical holds, two identical booked rows — nothing pairs (no arbitrary assignment)", () => {
    expect(
      matchHoldsToBookedRows(
        [hold("h1", "2026-05-10"), hold("h2", "2026-05-10")],
        [booked("b1", "2026-05-11"), booked("b2", "2026-05-11")],
      ),
    ).toEqual([]);
  });

  it("a booked row with two candidate holds on different days pairs with neither, even though one hold's only candidate is that row", () => {
    // h1 (May 8) sees only b1 (May 11). h2 (May 10) sees b1 and b2. b1 sees h1 and h2.
    const holds = [hold("h1", "2026-05-08"), hold("h2", "2026-05-10")];
    const rows = [booked("b1", "2026-05-11"), booked("b2", "2026-05-13")];
    // b2 sees only h2, but h2 has two candidates → b2 pairs with nothing too.
    expect(matchHoldsToBookedRows(holds, rows)).toEqual([]);
  });

  it("a non-eligible booked row (older, kept only for the uniqueness count) still blocks the pair", () => {
    expect(
      matchHoldsToBookedRows(
        [hold("h1", "2026-05-10")],
        [booked("b-old", "2026-05-10", { eligibleForPairing: false }), booked("b-new", "2026-05-12")],
      ),
    ).toEqual([]);
  });

  it("a non-eligible booked row never receives a pair, even when it is the hold's only candidate", () => {
    expect(
      matchHoldsToBookedRows(
        [hold("h1", "2026-05-10")],
        [booked("b-old", "2026-05-11", { eligibleForPairing: false })],
      ),
    ).toEqual([]);
  });

  it("a competitor outside the window or with another key does not block", () => {
    expect(
      matchHoldsToBookedRows(
        [hold("h1", "2026-05-10")],
        [
          booked("b1", "2026-05-11"),
          booked("far", "2026-05-14"), // 4 days
          booked("before", "2026-05-09"), // before the hold
          booked("other-acc", "2026-05-11", { accountId: "acc-B" }),
          booked("other-amt", "2026-05-11", { amountMinor: 4_320 }),
        ],
      ),
    ).toEqual([{ holdId: "h1", bookedId: "b1" }]);
  });

  it("a competing hold outside the booked row's window does not block", () => {
    expect(
      matchHoldsToBookedRows(
        [hold("h1", "2026-05-10"), hold("h-old", "2026-05-07"), hold("h-after", "2026-05-12")],
        [booked("b1", "2026-05-11")],
      ),
    ).toEqual([{ holdId: "h1", bookedId: "b1" }]);
  });

  it("a recurring amount pairs each occurrence once it is unique inside its own window", () => {
    // Same amount twice a week apart: each hold has exactly one booked row in reach.
    const holds = [hold("h1", "2026-05-01"), hold("h2", "2026-05-08")];
    const rows = [booked("b1", "2026-05-02"), booked("b2", "2026-05-09")];
    expect(sorted(matchHoldsToBookedRows(holds, rows))).toEqual([
      { holdId: "h1", bookedId: "b1" },
      { holdId: "h2", bookedId: "b2" },
    ]);
  });

  it("no hold and no booked row ever appears in two returned pairs", () => {
    const holds = [hold("h1", "2026-05-01"), hold("h2", "2026-05-08"), hold("h3", "2026-05-08", { amountMinor: 1 })];
    const rows = [booked("b1", "2026-05-02"), booked("b2", "2026-05-09"), booked("b3", "2026-05-08", { amountMinor: 1 })];
    const result = matchHoldsToBookedRows(holds, rows);
    expect(new Set(result.map((m) => m.holdId)).size).toBe(result.length);
    expect(new Set(result.map((m) => m.bookedId)).size).toBe(result.length);
    expect(result).toHaveLength(3);
  });

  it("empty input on either side pairs nothing", () => {
    expect(matchHoldsToBookedRows([], [])).toEqual([]);
    expect(matchHoldsToBookedRows([hold("h1", "2026-05-10")], [])).toEqual([]);
    expect(matchHoldsToBookedRows([], [booked("b1", "2026-05-10")])).toEqual([]);
  });

  it("does not mutate its inputs", () => {
    const holds = [hold("h1", "2026-05-10")];
    const rows = [booked("b1", "2026-05-11")];
    const before = JSON.stringify([holds, rows]);
    matchHoldsToBookedRows(holds, rows);
    expect(JSON.stringify([holds, rows])).toBe(before);
  });
});

/**
 * An oracle written from §4.1's words alone — not from the implementation:
 * a pair (h, b) forms exactly when b is eligible, h's candidates among all
 * booked rows are exactly {b}, and b's candidates among all holds are exactly
 * {h}; a candidate agrees on account, direction, currency and amount, and
 * the hold is dated 0–3 days before b's booking date.
 */
function ymd(day: string): [number, number, number] {
  const [y = NaN, m = NaN, d = NaN] = day.split("-").map(Number);
  return [y, m, d];
}

function daysBetween(from: string, to: string): number {
  const [fy, fm, fd] = ymd(from);
  const [ty, tm, td] = ymd(to);
  return Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / 86_400_000);
}

function oracle(holds: HoldCandidate[], rows: BookedCandidate[]): HoldMatch[] {
  const cand = (h: HoldCandidate, b: BookedCandidate) => {
    const d = daysBetween(h.transactionDateResolved, b.bookingDate);
    return (
      h.accountId === b.accountId &&
      h.direction === b.direction &&
      h.currency === b.currency &&
      h.amountMinor === b.amountMinor &&
      d >= 0 &&
      d <= 3
    );
  };
  const out: HoldMatch[] = [];
  for (const h of holds) {
    for (const b of rows) {
      if (!b.eligibleForPairing || !cand(h, b)) continue;
      if (rows.filter((x) => cand(h, x)).length !== 1) continue;
      if (holds.filter((x) => cand(x, b)).length !== 1) continue;
      out.push({ holdId: h.id, bookedId: b.id });
    }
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

function isoDay(base: string, offset: number): string {
  const [y, m, d] = ymd(base);
  return new Date(Date.UTC(y, m - 1, d + offset)).toISOString().slice(0, 10);
}

function shuffle<T>(xs: T[], rand: () => number): T[] {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j] as T, a[i] as T];
  }
  return a;
}

function randomInstance(rand: () => number): { holds: HoldCandidate[]; rows: BookedCandidate[] } {
  // Small value spaces so collisions (competition) are frequent; base dates
  // straddle a month end, the leap day and the autumn DST weekend.
  const bases = ["2026-01-29", "2028-02-27", "2026-10-23", "2026-12-30"];
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)] as T;
  const base = pick(bases);
  const holds: HoldCandidate[] = [];
  const rows: BookedCandidate[] = [];
  const nh = Math.floor(rand() * 6);
  const nb = Math.floor(rand() * 6);
  for (let i = 0; i < nh; i++) {
    holds.push({
      id: `h${i}`,
      accountId: pick(["acc-A", "acc-B"]),
      direction: pick(["DBIT", "DBIT", "CRDT"] as const),
      currency: pick(["PLN", "PLN", "EUR"]),
      amountMinor: pick([100, 100, 250]),
      transactionDateResolved: isoDay(base, Math.floor(rand() * 6)),
      merchantKey: null,
    });
  }
  for (let i = 0; i < nb; i++) {
    rows.push({
      counterpartyNumber: null,
      id: `b${i}`,
      accountId: pick(["acc-A", "acc-B"]),
      direction: pick(["DBIT", "DBIT", "CRDT"] as const),
      currency: pick(["PLN", "PLN", "EUR"]),
      amountMinor: pick([100, 100, 250]),
      bookingDate: isoDay(base, Math.floor(rand() * 9) - 1),
      eligibleForPairing: rand() < 0.75,
      merchantKey: null,
    });
  }
  return { holds, rows };
}

describe("AC3 + AC5 against a rule-derived oracle, and S7 order-independence", () => {
  it("matches the oracle on 3000 random small instances, in any input order", () => {
    const rand = prng(20261001);
    let nonEmpty = 0;
    for (let i = 0; i < 3000; i++) {
      const { holds, rows } = randomInstance(rand);
      const expected = sorted(oracle(holds, rows));
      if (expected.length > 0) nonEmpty++;
      expect(sorted(matchHoldsToBookedRows(holds, rows)), `instance ${i}`).toEqual(expected);
      expect(
        sorted(matchHoldsToBookedRows(shuffle(holds, rand), shuffle(rows, rand))),
        `instance ${i} shuffled`,
      ).toEqual(expected);
    }
    // The generator must actually exercise pairing, not only rejection.
    expect(nonEmpty).toBeGreaterThan(300);
  });
});

describe("AC10 — idempotence and crash repair (as a rule)", () => {
  /** Applies matches as `pair_hold` would, then re-queries the pools the way
   * §4.1 scopes them: a paired hold is no longer pending/expired; a booked
   * row a hold points to is neither unpaired nor eligible. */
  function applyAndRequery(
    holds: HoldCandidate[],
    rows: BookedCandidate[],
    matches: HoldMatch[],
  ): { holds: HoldCandidate[]; rows: BookedCandidate[] } {
    const pairedHolds = new Set(matches.map((m) => m.holdId));
    const pairedRows = new Set(matches.map((m) => m.bookedId));
    return {
      holds: holds.filter((h) => !pairedHolds.has(h.id)),
      rows: rows.filter((b) => !pairedRows.has(b.id)),
    };
  }

  it("a second call on re-queried state after applying every pair yields nothing", () => {
    const holds = [hold("h1", "2026-05-01"), hold("h2", "2026-05-08"), hold("h3", "2026-05-08", { amountMinor: 7 })];
    const rows = [booked("b1", "2026-05-02"), booked("b2", "2026-05-09"), booked("b3", "2026-05-10", { amountMinor: 7 })];
    const first = matchHoldsToBookedRows(holds, rows);
    expect(first).toHaveLength(3);
    const next = applyAndRequery(holds, rows, first);
    expect(matchHoldsToBookedRows(next.holds, next.rows)).toEqual([]);
  });

  it("a crash after applying only some pairs: the next call yields exactly the outstanding ones", () => {
    const holds = [hold("h1", "2026-05-01"), hold("h2", "2026-05-08"), hold("h3", "2026-05-08", { amountMinor: 7 })];
    const rows = [booked("b1", "2026-05-02"), booked("b2", "2026-05-09"), booked("b3", "2026-05-10", { amountMinor: 7 })];
    const first = matchHoldsToBookedRows(holds, rows);
    const appliedBeforeCrash = first.filter((m) => m.holdId === "h2");
    const next = applyAndRequery(holds, rows, appliedBeforeCrash);
    expect(sorted(matchHoldsToBookedRows(next.holds, next.rows))).toEqual(
      sorted(first.filter((m) => m.holdId !== "h2")),
    );
  });

  it("a crash between storing the booked row and pairing it: the next run, still within 3 days, pairs it", () => {
    // Run 1 stored b1 and crashed before pairing. Run 2 (b1 still inserted
    // within 3 days, so still eligible) passes the same pools.
    const holds = [hold("h1", "2026-10-24")]; // DST weekend
    const rows = [booked("b1", "2026-10-26")];
    expect(matchHoldsToBookedRows(holds, rows)).toEqual([{ holdId: "h1", bookedId: "b1" }]);
  });

  it("a hold already expired (within 3 days) is still a candidate when the caller passes it (S10)", () => {
    // The matcher carries no hold_state; the caller passes pending and
    // recently-expired holds alike. It must pair it like any other.
    expect(matchHoldsToBookedRows([hold("h-expired", "2026-05-10")], [booked("b1", "2026-05-13")])).toEqual([
      { holdId: "h-expired", bookedId: "b1" },
    ]);
  });

  it("random instances: applying the result and calling again yields nothing", () => {
    const rand = prng(7);
    for (let i = 0; i < 1000; i++) {
      const { holds, rows } = randomInstance(rand);
      const first = matchHoldsToBookedRows(holds, rows);
      const next = applyAndRequery(holds, rows, first);
      expect(matchHoldsToBookedRows(next.holds, next.rows), `instance ${i}`).toEqual([]);
    }
  });

  it("calling twice on the same state returns the same pairs (no hidden state)", () => {
    const holds = [hold("h1", "2026-05-01"), hold("h2", "2026-05-08")];
    const rows = [booked("b1", "2026-05-02"), booked("b2", "2026-05-09")];
    expect(matchHoldsToBookedRows(holds, rows)).toEqual(matchHoldsToBookedRows(holds, rows));
  });
});

// #101 (production defect 2026-10-09; docs/bank-behaviour.md „That key is not unique enough”), /cto: a booked row with a
// counterparty number is a transfer, not a card booking. It never receives a hold, and it does not block a card pair.
describe("#101 — a card hold pairs only with a booked row without a counterparty number", () => {
  it("pairs with the card booking even when a same-key transfer exists in the window", () => {
    const h = hold("h", "2026-10-07");
    const transfer = booked("transfer", "2026-10-07", { counterpartyNumber: "11114020040000300201355387" });
    const card = booked("card", "2026-10-08");
    expect(matchHoldsToBookedRows([h], [transfer, card])).toEqual([{ holdId: "h", bookedId: "card" }]);
  });
  it("leaves the hold unpaired when the only same-key row is a transfer", () => {
    expect(matchHoldsToBookedRows([hold("h", "2026-10-07")],
      [booked("transfer", "2026-10-07", { counterpartyNumber: "11114020040000300201355387" })])).toEqual([]);
  });
  it("treats a blank counterparty number as absent (as own-transfer pairing does)", () => {
    expect(matchHoldsToBookedRows([hold("h", "2026-10-07")], [booked("card", "2026-10-08", { counterpartyNumber: "  " })]))
      .toEqual([{ holdId: "h", bookedId: "card" }]);
  });
});
