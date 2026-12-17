/** #101 verifier: expectations from C1–C3, invented values only. */
import { describe, expect, it } from "vitest";
import { matchHoldsToBookedRows, type BookedCandidate, type HoldCandidate } from "../../supabase/functions/_shared/holds/match.ts";

const hold: HoldCandidate = {
  id: "invented-hold", accountId: "invented-account", direction: "DBIT", currency: "PLN",
  amountMinor: 789, merchantKey: null, transactionDateResolved: "2028-02-28",
};
const card: BookedCandidate = {
  id: "invented-card", accountId: hold.accountId, direction: hold.direction, currency: hold.currency,
  amountMinor: hold.amountMinor, bookingDate: "2028-03-02", merchantKey: null, counterpartyNumber: null, eligibleForPairing: true,
};
const expected = [{ holdId: hold.id, bookedId: card.id }];

describe("hold-match-card-101 C1/C2", () => {
  it.each(["0", "invented-number", "  PL00000000000000000000000000\t", "\nX\r", "\u200b"])("nonblank %j never pairs or competes, regardless of eligibility or input order", counterpartyNumber => {
    for (const eligibleForPairing of [true, false]) {
      const transfer = { ...card, id: "invented-transfer", counterpartyNumber, eligibleForPairing };
      expect(matchHoldsToBookedRows([hold], [transfer])).toEqual([]);
      expect(matchHoldsToBookedRows([hold], [transfer, card])).toEqual(expected);
      expect(matchHoldsToBookedRows([hold], [card, transfer])).toEqual(expected);
    }
  });

  it.each([null, "", " ", "\t\n\r", "\u00a0\u2003\ufeff"])("absent/blank %j remains a card candidate", counterpartyNumber => {
    expect(matchHoldsToBookedRows([hold], [{ ...card, counterpartyNumber }])).toEqual(expected);
  });

  it("multiple transfers cannot block a single card, but duplicate card candidates still do", () => {
    const transfers = Array.from({ length: 5 }, (_, i) => ({ ...card, id: `invented-transfer-${i}`, counterpartyNumber: `invented-${i}` }));
    expect(matchHoldsToBookedRows([hold], [...transfers, card])).toEqual(expected);
    expect(matchHoldsToBookedRows([hold], [...transfers, card, { ...card, id: "invented-card-2" }])).toEqual([]);
    expect(matchHoldsToBookedRows([hold, { ...hold, id: "invented-hold-2" }], [...transfers, card])).toEqual([]);
  });
});

describe("hold-match-card-101 C3 boundaries", () => {
  it.each([
    ["2028-02-27", false], ["2028-02-28", true], ["2028-02-29", true],
    ["2028-03-01", true], ["2028-03-02", true], ["2028-03-03", false],
  ])("leap-day window booking %s: pair=%s", (bookingDate, pairs) => {
    expect(matchHoldsToBookedRows([hold], [{ ...card, bookingDate: bookingDate as string }])).toEqual(pairs ? expected : []);
  });
  it("empty input yields no matches", () => {
    expect(matchHoldsToBookedRows([], [card])).toEqual([]);
    expect(matchHoldsToBookedRows([hold], [])).toEqual([]);
    expect(matchHoldsToBookedRows([], [])).toEqual([]);
  });
});
