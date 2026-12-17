/** Invented values following docs/bank-behaviour.md's Iskra row layout, not bank exports. */
export const Iskra = "Iskra Bank";
export const LAZUR_NUMBER = "PL" + "11".repeat(13);
export const ISKRA_NUMBER = "PL" + "22".repeat(13);
export const OUTSIDE_NUMBER = "PL" + "33".repeat(13);
export const TITLES = [
  ["1234567890KAPITAL rata kredytu 123456789012", "2345678901KAPITAL rata kredytu 234567890123"],
  ["3456789012POLISA ochrona domu 345678901234", "4567890123POLISA ochrona domu 456789012345"],
  ["Skladka miesieczna za 567890123456 rata nr um. 07/678901234567/321/26", "Skladka miesieczna za 678901234567 rata nr um. 08/789012345678/432/26"],
] as const;
export function ingRow(patch: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    entry_reference: "A000000000000001", reference_number: "100000000000000001",
    booking_date: "2026-08-11", transaction_date: "2026-08-10", value_date: null,
    status: "BOOK", transaction_amount: { amount: "123.45", currency: "PLN" },
    credit_debit_indicator: "DBIT", remittance_information: [TITLES[0][0]],
    creditor: { name: null, postal_address: { address_line: ["Invented address"] } },
    debtor: { name: null, postal_address: { address_line: ["Invented address"] } },
    creditor_account: { iban: null, other: { identification: OUTSIDE_NUMBER.slice(2), scheme_name: "BBAN" } },
    debtor_account: { iban: null, other: { identification: ISKRA_NUMBER.slice(2), scheme_name: "BBAN" } },
    creditor_account_additional_identification: null, debtor_account_additional_identification: null,
    bank_transaction_code: null, merchant_category_code: null, note: null, transaction_id: null,
    exchange_rate: null, balance_after_transaction: { amount: "456.78", currency: "PLN" },
    ...patch,
  };
}
