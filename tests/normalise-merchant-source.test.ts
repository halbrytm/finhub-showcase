/** AC63 verifier cases, all invented. */
import { describe, expect, it } from "vitest";
import { normaliseLazurPage } from "../supabase/functions/_shared/normalise/lazur.ts";
import { normaliseOrbitaPage } from "../supabase/functions/_shared/normalise/orbita.ts";
import { deriveTitleKey, toUpsertRow } from "../supabase/functions/_shared/normalise/transaction.ts";

const context = { accountId: "11111111-1111-4111-8111-111111111111",
  rawPayloadId: "22222222-2222-4222-8222-222222222222" };
function row(overrides: Record<string, unknown> = {}) {
  return { entry_reference: "invented-1", booking_date: "2026-03-04", transaction_date: "2026-03-03",
    value_date: "2026-03-02", status: "BOOK", credit_debit_indicator: "DBIT",
    transaction_amount: { amount: "12.34", currency: "PLN" },
    remittance_information: ["Invented description 987"], ...overrides };
}

describe("AC63 — normalised merchant source reaches the upsert row", () => {
  it.each([
    ["Lazur debit counterparty", normaliseLazurPage, { creditor: { name: "Invented payee" } }, "counterparty"],
    ["Lazur credit debtor", normaliseLazurPage, { credit_debit_indicator: "CRDT", debtor: { name: "Invented sender" } }, "counterparty"],
    ["Lazur blank creditor", normaliseLazurPage, { creditor: { name: "\u00a0" } }, "description"],
    ["Lazur wrong-side debtor", normaliseLazurPage, { debtor: { name: "Invented self" } }, "description"],
    ["Orbita creditor", normaliseOrbitaPage, { creditor: { name: "Invented Orbita party" } }, "counterparty"],
    ["Orbita blank creditor", normaliseOrbitaPage, { creditor: { name: "\u3000" } }, "description"],
  ] as const)("%s", (_label, mapper, overrides, expected) => {
    const mapped = mapper({ transactions: [row(overrides)] }, context).transactions[0]!;
    expect(mapped.merchantSource).toBe(expected);
    expect(toUpsertRow(mapped).merchant_source).toBe(expected);
  });

  it.each([normaliseLazurPage, normaliseOrbitaPage])("stores null when no merchant exists", mapper => {
    const mapped = mapper({ transactions: [row({ remittance_information: [], creditor: undefined, debtor: undefined })] }, context).transactions[0]!;
    expect(mapped.merchantDisplay).toBeNull();
    expect(mapped.merchantSource).toBeNull();
    expect(toUpsertRow(mapped).merchant_source).toBeNull();
  });
});

describe("AC63 — title key is AC10's description transform", () => {
  it("uppercases, collapses each digit run and whitespace run, and trims", () => {
    expect(deriveTitleKey(" \t invented  transfer  12345\nApt 67 \u00a0")).toBe("INVENTED TRANSFER # APT #");
  });
  it.each([null, "", " \t\u00a0\u3000"]) ("returns null for absent or blank description %j", value => {
    expect(deriveTitleKey(value)).toBeNull();
  });
});
