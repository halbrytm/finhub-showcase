import { describe, expect, it } from "vitest";

import {
  accountUidFromTransactionsEndpoint,
  isTransactionsEndpoint,
} from "../../supabase/functions/_shared/eb/transactions.ts";

describe("AC61 — a stored transactions page is not mistaken for a balances page", () => {
  it.each([
    "/accounts//transactions",
    "/accounts/invented/nested/transactions",
    "/accounts/invented/transactions/transactions",
    "/accounts/invented/\nlinebreak/transactions",
    "/accounts/invented/\rlinebreak/transactions",
    "/accounts/invented/\tlinebreak/transactions",
  ])("recognises a transactions page whose endpoint cannot yield one uid: %s", (endpoint) => {
    expect(accountUidFromTransactionsEndpoint(endpoint)).toBeNull();
    expect(isTransactionsEndpoint(endpoint)).toBe(true);
  });

  it.each([
    "/accounts//balances",
    "/accounts/invented/balances",
    "/accounts/invented/transactions/balances",
    "/accounts/invented/nested/balances",
    "/accounts/invented/\nlinebreak/transactions/balances",
    "/accounts/invented/\rlinebreak/balances",
    "/accounts/invented/\tlinebreak/balances",
    "/accounts//transactions/balances",
  ])("does not classify a balances endpoint as a transactions page: %s", (endpoint) => {
    expect(isTransactionsEndpoint(endpoint)).toBe(false);
  });

  it.each([
    "/accounts/invented/transactions",
    "/accounts/invented/\nlinebreak/transactions",
    "/accounts//transactions",
  ])("recognises every transactions-shaped endpoint, including malformed uids: %s", (endpoint) => {
    expect(isTransactionsEndpoint(endpoint)).toBe(true);
  });
});
