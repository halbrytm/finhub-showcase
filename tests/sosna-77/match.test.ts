import { describe, expect, it } from "vitest";
import {
  normaliseNumber,
  planOwnTransferPairs,
  sameNumber,
  type HouseholdAccount,
  type PairCandidate,
  type PlannedPair,
} from "../../supabase/functions/_shared/pairs/match.ts";

// All accounts, transactions, numbers, and amounts below are invented.
const A = "11111111111111111111111111";
const B = "22222222222222222222222222";
const C = "33333333333333333333333333";
const EXTERNAL = "99999999999999999999999999";
const accounts: HouseholdAccount[] = [
  { id: "Lazur", ownNumber: `PL${A}` },
  { id: "Sosna", ownNumber: B },
  { id: "Orbita", ownNumber: `PL${C}` },
  { id: "Card", ownNumber: null },
];
const ownTransfer = new Set(["own-transfer"]);

function row(id: string, overrides: Partial<PairCandidate> = {}): PairCandidate {
  return {
    id,
    accountId: "Lazur",
    status: "BOOK",
    direction: "DBIT",
    amountMinor: 80_000,
    currency: "PLN",
    resolvedDate: "2026-03-10",
    categoryId: null,
    counterpartyNumber: null,
    paired: false,
    brokenByMember: false,
    ...overrides,
  };
}

function credit(id: string, overrides: Partial<PairCandidate> = {}): PairCandidate {
  return row(id, { accountId: "Sosna", direction: "CRDT", ...overrides });
}

function plan(candidates: PairCandidate[], windowDays = 2, household = accounts): PlannedPair[] {
  return planOwnTransferPairs({ candidates, accounts: household, ownTransferCategoryIds: ownTransfer, windowDays });
}

describe("Sosna #77: AC21 — one evidence-backed fit", () => {
  it("pairs when the debit names the credit account, including normalised IBAN forms", () => {
    expect(plan([
      row("d", { counterpartyNumber: ` pl ${B.slice(0, 12)} ${B.slice(12)} ` }),
      credit("c", { resolvedDate: "2026-03-12" }),
    ])).toEqual([{ debitId: "d", creditId: "c", evidence: "number" }]);
  });

  it("pairs when only the credit names the debit account", () => {
    expect(plan([row("d"), credit("c", { counterpartyNumber: A })])).toEqual([
      { debitId: "d", creditId: "c", evidence: "number" },
    ]);
  });

  it("pairs by category only when both unnumbered sides are own transfers", () => {
    expect(plan([
      row("d", { categoryId: "own-transfer" }),
      credit("c", { categoryId: "own-transfer" }),
    ])).toEqual([{ debitId: "d", creditId: "c", evidence: "category" }]);
  });

  it("includes exactly the window edge and excludes one day beyond it", () => {
    const debit = row("d", { counterpartyNumber: B });
    expect(plan([debit, credit("edge", { resolvedDate: "2026-03-12" })])).toHaveLength(1);
    expect(plan([debit, credit("beyond", { resolvedDate: "2026-03-13" })])).toEqual([]);
    expect(plan([debit, credit("before-edge", { resolvedDate: "2026-03-08" })])).toHaveLength(1);
    expect(plan([debit, credit("before-beyond", { resolvedDate: "2026-03-07" })])).toEqual([]);
  });

  it("requires equal amount and currency, opposite directions, and different accounts", () => {
    const debit = row("d", { counterpartyNumber: B, categoryId: "own-transfer" });
    expect(plan([debit, credit("different-amount", { amountMinor: 80_001 })])).toEqual([]);
    expect(plan([debit, credit("different-currency", { currency: "EUR" })])).toEqual([]);
    expect(plan([debit, credit("same-direction", { direction: "DBIT" })])).toEqual([]);
    expect(plan([
      row("same-account-1", { categoryId: "own-transfer" }),
      row("same-account-2", { direction: "CRDT", categoryId: "own-transfer" }),
    ])).toEqual([]);
  });
});

describe("Sosna #77: AC22, AC23, S7, S12 — evidence is indispensable", () => {
  it("does not pair equal amount, direction and date without numbers or categories", () => {
    expect(plan([row("d"), credit("c")])).toEqual([]);
  });

  it("does not pair with just one own-transfer category and no numbers", () => {
    expect(plan([row("d", { categoryId: "own-transfer" }), credit("c")])).toEqual([]);
    expect(plan([row("d"), credit("c", { categoryId: "own-transfer" })])).toEqual([]);
  });

  it("does not pair the ZUS-shaped third-party credit with an Lazur savings debit", () => {
    expect(plan([
      row("a-savings-debit", { categoryId: "own-transfer", counterpartyNumber: null }),
      credit("z-external-credit", { amountMinor: 80_000, counterpartyNumber: EXTERNAL }),
    ])).toEqual([]);
  });

  it("does not pair the same savings debit with an unnumbered, uncategorised credit", () => {
    expect(plan([
      row("savings-debit", { categoryId: "own-transfer" }),
      credit("uncategorised-credit"),
    ])).toEqual([]);
  });

  it("a number naming a third household account restricts that row even if the other side names it", () => {
    expect(plan([
      row("d", { counterpartyNumber: C, categoryId: "own-transfer" }),
      credit("c", { counterpartyNumber: A, categoryId: "own-transfer" }),
    ])).toEqual([]);
    expect(plan([
      row("d", { counterpartyNumber: B, categoryId: "own-transfer" }),
      credit("c", { counterpartyNumber: C, categoryId: "own-transfer" }),
    ])).toEqual([]);
  });

  it("a third-party number voids its category even when both sides are own-transfer categorised", () => {
    expect(plan([
      row("a-debit", { categoryId: "own-transfer" }),
      credit("z-credit", { categoryId: "own-transfer", counterpartyNumber: EXTERNAL }),
    ])).toEqual([]);
  });
});

describe("Sosna #77: AC24, S8 — fit-component ambiguity", () => {
  const debit1 = row("d1", { counterpartyNumber: B, resolvedDate: "2026-04-02" });
  const debit2 = row("d2", { counterpartyNumber: B, resolvedDate: "2026-04-01" });
  const credit1 = credit("c1", { counterpartyNumber: A, resolvedDate: "2026-04-03" });
  const credit2 = credit("c2", { counterpartyNumber: A, resolvedDate: "2026-04-02" });

  it("pairs a complete two-by-two block in each side's date order", () => {
    expect(plan([debit1, credit1, debit2, credit2])).toEqual([
      { debitId: "d1", creditId: "c1", evidence: "number" },
      { debitId: "d2", creditId: "c2", evidence: "number" },
    ]);
  });

  it("pairs none of two outgoing and one incoming fits", () => {
    expect(plan([debit1, credit2, debit2])).toEqual([]);
  });

  it("pairs none of a chain across three household accounts", () => {
    expect(plan([
      row("a", { categoryId: "own-transfer" }),
      credit("b", { categoryId: "own-transfer" }),
      row("c", { accountId: "Orbita", categoryId: "own-transfer" }),
    ])).toEqual([]);
  });

  it("pairs none of an equal-count component that is not a complete block", () => {
    expect(plan([
      row("d1", { categoryId: "own-transfer", resolvedDate: "2026-05-01" }),
      credit("c1", { categoryId: "own-transfer", resolvedDate: "2026-05-02" }),
      row("d2", { categoryId: "own-transfer", resolvedDate: "2026-05-03" }),
      credit("c2", { categoryId: "own-transfer", resolvedDate: "2026-05-04" }),
    ], 1)).toEqual([]); // d1-c1-d2-c2 is connected, but d1 does not fit c2.
  });

  it("pairs none of a two-by-two block touched by an outsider", () => {
    const block = [
      row("d1", { categoryId: "own-transfer" }),
      row("d2", { categoryId: "own-transfer" }),
      credit("c1", { categoryId: "own-transfer" }),
      credit("c2", { categoryId: "own-transfer" }),
    ];
    expect(plan(block)).toHaveLength(2); // Positive control: it is a real block.
    expect(plan([...block, credit("outsider", { accountId: "Orbita", categoryId: "own-transfer" })])).toEqual([]);
  });

  it("has identical output after input order is reversed or shuffled", () => {
    const items = [debit1, credit1, debit2, credit2];
    const expected = plan(items);
    expect(plan([...items].reverse())).toEqual(expected);
    expect(plan([credit2, debit1, credit1, debit2])).toEqual(expected);
  });
});

describe("Sosna #77: AC25 — non-candidates are absent, not ambiguity blockers", () => {
  const d = row("d", { counterpartyNumber: B, resolvedDate: "2026-01-01" });
  const c = credit("c", { resolvedDate: "2026-01-01" });

  it("pairs on 2026-01-01 but never on 2025-12-31", () => {
    expect(plan([d, c])).toHaveLength(1);
    expect(plan([row("old", { ...d, id: "old", resolvedDate: "2025-12-31" }), c])).toEqual([]);
  });

  it.each([
    ["HOLD", { status: "HOLD" }],
    ["already paired", { paired: true }],
    ["member-broken", { brokenByMember: true }],
  ])("never pairs a %s row", (_label, flags) => {
    expect(plan([row("ineligible", { ...d, id: "ineligible", ...flags }), c])).toEqual([]);
  });

  it("a member-broken row does not block its would-be partner from another fit", () => {
    expect(plan([
      row("broken", { ...d, id: "broken", brokenByMember: true }),
      row("eligible", { ...d, id: "eligible" }),
      c,
    ])).toEqual([{ debitId: "eligible", creditId: "c", evidence: "number" }]);
  });
});

describe("Sosna #77: number and window boundaries", () => {
  it("compares spaces, lower case and 26 bare digits as the same Polish account", () => {
    expect(normaliseNumber(` pl ${A.slice(0, 8)} ${A.slice(8)} `)).toBe(`PL${A}`);
    expect(sameNumber(A, `pl ${A}`)).toBe(true);
    expect(sameNumber(" ", "")).toBe(false);
  });

  it("does not treat an account with no own number as named evidence", () => {
    expect(plan([
      row("d", { accountId: "Card" }),
      credit("c", { counterpartyNumber: EXTERNAL }),
    ])).toEqual([]);
  });

  it("allows zero days for the same day, not the next; rejects invalid windows", () => {
    const d = row("d", { counterpartyNumber: B });
    expect(plan([d, credit("same-day")], 0)).toHaveLength(1);
    expect(plan([d, credit("next-day", { resolvedDate: "2026-03-11" })], 0)).toEqual([]);
    for (const windowDays of [-1, 0.5, Number.NaN]) {
      expect(() => plan([d, credit("c")], windowDays)).toThrow();
    }
  });
});
