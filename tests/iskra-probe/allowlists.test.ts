import { describe, expect, it } from "vitest";
import {
  BALANCE_TYPE_CODES, CASH_ACCOUNT_TYPE_CODES, CREDIT_DEBIT_CODES, SESSION_STATUS_CODES,
  TRANSACTION_STATUS_CODES, USAGE_CODES,
  formatAccountLines, formatBalancesLines, formatTransactionsLines, readSessionStatus,
  summariseAccount, summariseBalances, summariseTransactions, topLevelKeys,
} from "../../scripts/iskra-probe/summary.ts";

const accountLines = (body: unknown) => formatAccountLines("fixture", summariseAccount(body)).join("\n");
const balanceLines = (body: unknown) => formatBalancesLines(summariseBalances(body)).join("\n");
const transactionLines = (body: unknown) => formatTransactionsLines(summariseTransactions([body])).join("\n");

// Independent public reference snapshots, not expectations copied from the probe.
// EB API reference: https://enablebanking.com/docs/api/reference/
// ISO cash types: ExternalCashAccountType1Code, 2Q2026_externalcodesets_v3.xsd,
// downloaded through ISO's external-code-sets page on 2026-10-24.
const isoCashTypes = "CACC CARD CASH CHAR CISH COMM CPAC LLSV LOAN MGLD MOMA NREX ODFT ONDP OTHR SACC SLRY SVGS TAXE TRAN TRAS VACC NFCA RFCA REFC NLCY RLCY ODEP".split(" ");
const ebBalanceTypes = "CLAV CLBD FWAV INFO ITAV ITBD OPAV OPBD OTHR PRCD VALU XPCD".split(" ");
const ebTransactionStatuses = "BOOK CNCL HOLD OTHR PDNG RJCT SCHD".split(" ");
const ebSessionStatuses = "AUTHORIZED CANCELLED CLOSED EXPIRED INVALID PENDING_AUTHORIZATION RETURNED_FROM_BANK REVOKED".split(" ");

describe("Iskra probe round-2 closed code lists", () => {
  it("contains only independently verified ISO or EB codes", () => {
    // INFO is an ISO balance code, but not a transaction status in today's EB docs.
    // Report this mismatch without inventing a requirement to accept every EB code.
    for (const [actual, reference] of [
      [CASH_ACCOUNT_TYPE_CODES, isoCashTypes], [BALANCE_TYPE_CODES, ebBalanceTypes],
      [CREDIT_DEBIT_CODES, ["DBIT", "CRDT"]], [USAGE_CODES, ["PRIV", "ORGA"]],
      [SESSION_STATUS_CODES, ebSessionStatuses],
      [TRANSACTION_STATUS_CODES, [...ebTransactionStatuses, "INFO"]],
    ] as const) {
      expect(actual.length).toBeGreaterThan(0);
      expect(new Set(actual).size).toBe(actual.length);
      for (const code of actual) expect(reference).toContain(code);
    }
  });

  const fields = [
    { field: "cash_account_type", valid: "CACC", foreign: "DBIT", render: (v: unknown) => accountLines({ cash_account_type: v }) },
    { field: "usage", valid: "PRIV", foreign: "CACC", render: (v: unknown) => accountLines({ usage: v }) },
    { field: "balance_type", valid: "ITAV", foreign: "DBIT", render: (v: unknown) => balanceLines({ balances: [{ balance_type: v }] }) },
    { field: "credit_debit_indicator", valid: "DBIT", foreign: "CACC", render: (v: unknown) => transactionLines({ credit_debit_indicator: v }) },
    { field: "transaction status", valid: "BOOK", foreign: "CACC", render: (v: unknown) => transactionLines({ status: v }) },
    { field: "session status", valid: "AUTHORIZED", foreign: "CACC", render: (v: unknown) => readSessionStatus({ status: v }, new Date("2031-01-01T00:00:00Z")).status },
  ];
  for (const { field, valid, foreign, render } of fields) {
    it(`${field} uses its own list, not a union of valid codes`, () => {
      expect(render(valid)).toContain(valid);
      expect(render(foreign)).not.toContain(foreign);
      expect(render(foreign)).toContain("(inna wartość)");
    });
    it(`${field} rejects new code-shaped and malformed personal canaries`, () => {
      for (const value of ["EWA", "XYZ", "LENA_TESTOWA", "PRIVATE_42", `${valid}_LENA`,
        ` ${valid}`, `${valid}\n`, `${valid}\u001b[31m`, valid.toLowerCase(),
        12345, ["LENA_TESTOWA"], { name: "LENA_TESTOWA" }]) {
        const output = render(value);
        expect(output).toContain("(inna wartość)");
        // Compare all value lines to a redacted string control: "book" also
        // occurs in the fixed booking_date label. Key inventories are checked
        // separately below; an object-valued field legitimately adds key paths.
        const valueLines = (text: string) => text.split("\n").filter((line) => !line.includes("pola"));
        expect(valueLines(output)).toEqual(valueLines(render("LENA_TESTOWA")));
        expect(output).not.toContain("LENA_TESTOWA");
      }
      for (const value of [undefined, null, "", " \t\n"]) expect(render(value)).toContain("(brak)");
    });
  }
});

describe("Iskra probe round-2 product and key boundaries", () => {
  it("withholds even product text identical to an approved code", () => {
    for (const product of ["CACC", "BOOK", "PRIV", "PLN", "EWA", "🦉Lena", "x".repeat(10000)])
      expect(accountLines({ product })).not.toContain(product);
    expect(summariseAccount({ product: "  🦉Lena  " }).product).toBe("obecne (5 znaków)");
    for (const product of [null, undefined, "", " \t"]) expect(summariseAccount({ product }).product).toBe("(brak)");
    expect(summariseAccount({ product: { name: "Lena Testowa" } }).product).toBe("(inna wartość)");
  });

  it("prints the permitted lower-case holder-like key zofia_fikcyjna (documented limitation)", () => {
    const key = "zofia_fikcyjna";
    for (const output of [accountLines({ [key]: "private value" }),
      balanceLines({ balances: [{ [key]: "private value" }] }), transactionLines({ [key]: "private value" })]) {
      expect(output).toContain(key);
      expect(output).not.toContain("private value");
    }
    expect(topLevelKeys({ [key]: "private value" })).toEqual([key]);
  });

  it("allows 40 lower-case key characters but hides 41 and malformed nested keys", () => {
    const permitted = ["a", "a".repeat(40), "a_b"];
    expect(topLevelKeys(Object.fromEntries(permitted.map((key) => [key, true])))).toEqual([...permitted].sort());
    for (const key of ["a".repeat(41), "_lena", "lena2", "LENA_TESTOWA", "lena-testowa", "żofia", "lena\u001b[31m"]) {
      expect(topLevelKeys({ [key]: true })).toEqual(["(inny klucz)"]);
      for (const output of [accountLines({ [key]: "filled", outer: { [key]: "filled" } }),
        balanceLines({ balances: [{ [key]: "filled" }] }), transactionLines({ [key]: "filled" })]) {
        expect(output).not.toContain(key);
        expect(output).toContain("(inny klucz)");
      }
    }
  });
});

describe("Iskra probe round-2 currency privacy", () => {
  // EWA is an invented holder-name canary; neither EWA nor XYZ occurs in
  // SIX List One, retrieved 2026-10-24. A three-letter regex is not an ISO list.
  for (const [field, render] of [
    ["account", (v: string) => accountLines({ currency: v })],
    ["balance", (v: string) => balanceLines({ balances: [{ balance_amount: { currency: v } }] })],
  ] as const) {
    it.each(["EWA", "XYZ"])(`${field} currency does not print an unassigned personal/code-shaped value: %s`, (value) => {
      expect(render("PLN")).toContain("PLN");
      expect(render(value)).not.toContain(value);
    });
  }
});
