import { describe, expect, it } from "vitest";
import { mapperFor } from "../../supabase/functions/_shared/normalise/mapper.ts";
import { normaliseLazurPage } from "../../supabase/functions/_shared/normalise/lazur.ts";
import { Iskra, ISKRA_NUMBER, LAZUR_NUMBER, OUTSIDE_NUMBER, TITLES, ingRow } from "./fixtures.ts";

const context = { accountId: "invented-account", rawPayloadId: "invented-page" };
const map = (rows: unknown[]) => mapperFor(Iskra)({ transactions: rows }, context);

describe("Iskra-2 AC2a independent row contract", () => {
  it("three recurring charge shapes keep one exact key each across months, without merging different charges", () => {
    const expectedKeys = ["#KAPITAL RATA KREDYTU #", "#POLISA OCHRONA DOMU #", "SKLADKA MIESIECZNA ZA # RATA NR UM. #/#/#/#"];
    const rows = TITLES.flatMap((titles, i) => titles.map((title, month) => ingRow({
      entry_reference: `A0000000000000${i}${month}`,
      transaction_date: `2026-0${month + 7}-10`, remittance_information: [title],
    })));
    const result = map(rows);
    expect(result.withoutMerchantCount).toBe(0);
    expect(result.transactions.map(r => r.merchantKey)).toEqual(expectedKeys.flatMap(key => [key, key]));
    expect(new Set(result.transactions.map(r => r.merchantKey)).size).toBe(3);
    expect(result.transactions.map(r => r.merchantDisplay)).toEqual(TITLES.flat());
    for (const r of result.transactions) expect(r).toMatchObject({ merchantSource: "description", operationType: null });
  });

  it.each([undefined, null, [], [""], [null], ["   \t\n"]])("blank or absent first remittance %j yields null merchant, never an empty key", remittance => {
    const result = map([ingRow({ remittance_information: remittance })]);
    expect(result.transactions).toHaveLength(1);
    expect(result.transactions[0]).toMatchObject({ merchantDisplay: null, merchantKey: null, merchantSource: null });
    expect(result.withoutMerchantCount).toBe(1);
  });

  it("preserves the complete measured row including null value_date, exact grosze, dates and provenance", () => {
    expect(map([ingRow()])).toEqual({ withoutMerchantCount: 0, transactions: [{
      ...context, entryReference: "A000000000000001", bookingDate: "2026-08-11", transactionDate: "2026-08-10",
      valueDate: null, transactionDateResolved: "2026-08-10", status: "BOOK", amountMinor: 12345, currency: "PLN",
      direction: "DBIT", descriptionRaw: TITLES[0][0], merchantDisplay: TITLES[0][0],
      merchantKey: "#KAPITAL RATA KREDYTU #", merchantSource: "description", operationType: null,
      counterpartyNumber: OUTSIDE_NUMBER,
    }] });
  });

  it("falls back to booking date, keeps the inclusive January floor, deduplicates references and handles empty pages", () => {
    const result = map([
      ingRow({ transaction_date: null, booking_date: "2026-01-01" }),
      ingRow({ transaction_date: null, booking_date: "2026-01-01" }),
      ingRow({ entry_reference: "old", transaction_date: "2025-12-31" }),
      null, "not a row",
    ]);
    expect(result.transactions).toHaveLength(1);
    expect(result.transactions[0]).toMatchObject({ transactionDate: null, valueDate: null, transactionDateResolved: "2026-01-01" });
    for (const page of [null, {}, { transactions: null }, { transactions: [] }]) {
      expect(mapperFor(Iskra)(page, context)).toEqual({ transactions: [], withoutMerchantCount: 0 });
    }
  });

  it("drops well-formed HOLD and PDNG rows, retaining only BOOK", () => {
    const result = map([ingRow(), ingRow({ status: "HOLD", entry_reference: "hold" }),
      ingRow({ status: "PDNG", entry_reference: "pending" })]);
    expect(result.transactions.map(r => r.entryReference)).toEqual(["A000000000000001"]);
  });

  it.each(["HOLD", "PDNG", "RJCT", "", null, undefined])("drops %s before examining deliberately malformed non-BOOK fields", status => {
    expect(map([{ status, transaction_amount: null }])).toEqual({ transactions: [], withoutMerchantCount: 0 });
  });

  it.each(["DBIT", "CRDT"])("AC4: %s takes the direction's number from other.identification, not the owner's side", direction => {
    const result = map([ingRow({ credit_debit_indicator: direction,
      creditor_account: { iban: null, other: { identification: ISKRA_NUMBER.slice(2).match(/.{1,2}/g)!.join(" ") } },
      debtor_account: { iban: null, other: { identification: LAZUR_NUMBER.slice(2) } },
    })]);
    expect(result.transactions[0]).toMatchObject({ direction, counterpartyNumber: direction === "DBIT" ? ISKRA_NUMBER : LAZUR_NUMBER });
  });

  it.each([
    { transaction_date: null, booking_date: null }, { entry_reference: null },
    { credit_debit_indicator: "OTHER" }, { transaction_amount: null },
    { transaction_amount: { amount: "-1.00", currency: "PLN" } },
    { transaction_amount: { amount: "1.001", currency: "PLN" } },
    { transaction_amount: { amount: "90071992547409.92", currency: "PLN" } },
    { transaction_amount: { amount: "1.00", currency: null } },
  ])("malformed BOOK row %j names Iskra, not Lazur", patch => {
    expect(() => map([ingRow(patch)])).toThrow(/^iskra normalise:/i);
    try { map([ingRow(patch)]); } catch (error) { expect(String(error)).not.toMatch(/lazur/i); }
  });
});

describe("Iskra-2 unchanged Lazur contract", () => {
  it("Lazur still accepts HOLD with null booking_date and preserves the entire output", () => {
    const title = "Sklep Wymyslony 123";
    expect(normaliseLazurPage({ transactions: [ingRow({ status: "HOLD", booking_date: null,
      remittance_information: [title, "Zakup karta"], creditor: { name: null },
    })] }, context)).toEqual({ withoutMerchantCount: 0, transactions: [{
      ...context, entryReference: "A000000000000001", bookingDate: null, transactionDate: "2026-08-10",
      valueDate: null, transactionDateResolved: "2026-08-10", status: "HOLD", amountMinor: 12345, currency: "PLN",
      direction: "DBIT", descriptionRaw: `${title} / Zakup karta`, merchantDisplay: title,
      merchantKey: "SKLEP WYMYSLONY #",
      merchantSource: "description", operationType: "Zakup karta", counterpartyNumber: OUTSIDE_NUMBER,
    }] });
  });
});
