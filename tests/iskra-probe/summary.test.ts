import { describe, expect, it } from "vitest";
import {
  formatAccountLines, formatBalancesLines, formatShare, formatTransactionsLines,
  summariseAccount, summariseBalances, summariseTransactions,
} from "../../scripts/iskra-probe/summary.ts";

// Invented canaries only. Expectations come from #144's verification brief:
// no customer values in printable lines, blanks absent, percentages floored.
const iban = "PL00112233445566778899001122";
const name = "Zofia Fikcyjna";
const date = "2031-02-17";
const amount = "76543.21";
const description = "Invented private purchase canary";

function accountLines(account: unknown): string {
  return formatAccountLines("fixture", summariseAccount(account)).join("\n");
}

describe("Iskra probe printable summaries", () => {
  it("does not print IBAN, holder, amount, date, description or long product values", () => {
    const longProduct = "Private product canary ".repeat(5);
    const output = [
      accountLines({ uid: "invented-uid", iban, name, product: longProduct,
        cash_account_type: "CACC", usage: "PRIV", currency: "PLN" }),
      ...formatBalancesLines(summariseBalances({ balances: [{ balance_type: "ITAV",
        balance_amount: { amount, currency: "PLN" }, reference_date: date }] })),
      ...formatTransactionsLines(summariseTransactions([{ booking_date: date,
        transaction_amount: { amount, currency: "PLN" }, creditor: { name },
        creditor_account: { iban }, credit_debit_indicator: "DBIT", status: "BOOK",
        remittance_information: [description] }])),
    ].join("\n");
    for (const value of [iban, name, amount, date, description, longProduct.trim(), "invented-uid"])
      expect(output).not.toContain(value);
    // Positive control: the probe must still report useful shapes and counts.
    for (const value of ["CACC", "PRIV", "PLN", "ITAV", "BOOK", "DBIT", "100%"])
      expect(output).toContain(value);
  });

  it.each([
    "Konto Zofia Fikcyjna", "Zofia Fikcyjna", "Private product 2031-02-17",
    "Private product " + "x".repeat(70), "private@example.invalid", "Private\nname",
    "PL00 1122 3344 5566 7788 9900 1122",
  ])("does not print a customer-bearing product: %s", (product) => {
    expect(accountLines({ product })).not.toContain(product.trim());
  });

  it.each(["ZOFIA_FIKCYJNA", "76543.21", "2031-02-17", iban, "NAME\nINJECT", "private@example.invalid"])(
    "does not print personal values smuggled into code fields: %s", (value) => {
      const output = [accountLines({ cash_account_type: value, usage: value, currency: value }),
        ...formatBalancesLines(summariseBalances({ balances: [{ balance_type: value }] })),
        ...formatTransactionsLines(summariseTransactions([{ status: value, credit_debit_indicator: value }]))].join("\n");
      expect(output).not.toContain(value);
    },
  );

  it.each([iban, "Zofia_Fikcyjna", "2031-02-17", "private@example.invalid", "name\ninjected"])(
    "does not print a personal value used as a JSON key: %s", (key) => {
      const output = [accountLines({ [key]: "filled" }),
        ...formatBalancesLines(summariseBalances({ balances: [{ [key]: "filled" }] })),
        ...formatTransactionsLines(summariseTransactions([{ [key]: "filled" }]))].join("\n");
      expect(output).not.toContain(key);
    },
  );
});

describe("Iskra probe shares and counts", () => {
  it("counts blank strings as absent, including nested account numbers and remittance arrays", () => {
    const rows = [
      { booking_date: "", value_date: " \t", transaction_date: "\n", credit_debit_indicator: "DBIT",
        creditor_account: { iban: " ", other: { identification: "\t" } }, remittance_information: ["", " "] },
      { booking_date: date, value_date: date, transaction_date: date, credit_debit_indicator: "CRDT",
        debtor_account: { other: { identification: "invented-number" } }, remittance_information: ["", description] },
    ];
    const summary = summariseTransactions(rows);
    expect(summary.total).toBe(2);
    for (const field of ["booking_date", "value_date", "transaction_date"] as const)
      expect(summary.dates[field]).toEqual({ present: 1, dateOnly: 1 });
    expect(summary.withCounterpartyAccount).toBe(1);
    expect(summary.withRemittanceText).toBe(1);
    expect(summary.creditDebit).toEqual(new Map([["DBIT", 1], ["CRDT", 1]]));
    expect(summariseBalances({ balances: [{ reference_date: " " }, { reference_date: date }] }).withReferenceDate).toBe(1);
    expect(summariseAccount({ iban: " ", account_id: { iban: "\n" } }).ibanAt).toBeNull();
  });

  it("floors 199/200 to 99% in all printed shares", () => {
    expect(formatShare(199, 200)).toBe("199/200 (99%)");
    const rows = Array.from({ length: 200 }, (_, i) => i === 199 ? {} : {
      booking_date: date, value_date: date, transaction_date: date,
      creditor_account: { iban }, remittance_information: [description],
    });
    const lines = formatTransactionsLines(summariseTransactions(rows));
    expect(lines.filter((line) => line.includes("199/200 (99%)"))).toHaveLength(5);
    expect(lines.join("\n")).not.toContain("100%");
    const balances = formatBalancesLines(summariseBalances({ balances: rows.map((r) => ({ reference_date: r.booking_date })) }));
    expect(balances.join("\n")).toContain("199/200 (99%)");
  });

  it("reports empty input without NaN, Infinity or a made-up 100%", () => {
    expect(summariseTransactions([]).total).toBe(0);
    const output = [...formatTransactionsLines(summariseTransactions([])),
      ...formatBalancesLines(summariseBalances({ balances: [] }))].join("\n");
    expect(output).toContain("0/0");
    expect(output).not.toMatch(/NaN|Infinity|100%/);
  });

  it("counts duplicate rows, both directions and all observed statuses without deduplication", () => {
    const debit = { credit_debit_indicator: "DBIT", status: "BOOK", creditor_account: { iban } };
    const summary = summariseTransactions([debit, debit,
      { credit_debit_indicator: "CRDT", status: "HOLD", debtor_account: { iban } }]);
    expect(summary.total).toBe(3);
    expect(summary.withCounterpartyAccount).toBe(3);
    expect(summary.creditDebit).toEqual(new Map([["DBIT", 2], ["CRDT", 1]]));
    expect(summary.statuses).toEqual(new Map([["BOOK", 2], ["HOLD", 1]]));
  });
});
