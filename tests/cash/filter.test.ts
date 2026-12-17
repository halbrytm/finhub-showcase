import { describe, expect, it } from "vitest";
import { applyFilters, CASH_ACCOUNT, NO_FILTERS, type ListRow } from "../../supabase/functions/_shared/transactions/filter.ts";

const bank: ListRow = { id: "bank", accountId: "bank-account", resolvedDate: "2026-07-12", merchantDisplay: "Invented bank", descriptionRaw: "Bank description", amountMinor: 1200, currency: "PLN", direction: "DBIT", categoryId: null, categoryIsOwnTransfer: false, excludedFromTotals: false };
const cash = { ...bank, id: "cash", accountId: null, merchantDisplay: "Łódź invented market", descriptionRaw: null };

describe("cash rows in Transakcje filters (AC9, AC52)", () => {
  it("Konto Gotówka keeps cash and removes bank rows", () => {
    expect(applyFilters([bank, cash], { ...NO_FILTERS, accountId: CASH_ACCOUNT }).map(row => row.id)).toEqual(["cash"]);
  });

  it("search finds a cash Opis ignoring case and Polish diacritics", () => {
    expect(applyFilters([bank, cash], { ...NO_FILTERS, query: "LODZ" }).map(row => row.id)).toEqual(["cash"]);
  });
});
