// Job 4 step 2.2a (verification): title counting, pure.
// Criteria: .ai/specs/2026-09-29-job4-teach-the-app.md §4.2 ("{n}×" counts the merchant's
// transactions for a plain pair, or those whose derived title key equals the pair's for a title
// pair; title keys derived with `deriveTitleKey` over that merchant's transfers), §5 AC9, decision
// S5 (derived at read time, no second copy of the title transform). Invented values only.
import { describe, expect, it } from "vitest";

import {
  countMerchantTitles,
  indexTitleCounts,
  type CountedTransaction,
} from "../../supabase/functions/_shared/categorise/title-counts.ts";
import { deriveTitleKey } from "../../supabase/functions/_shared/normalise/transaction.ts";

const shop = "INVENTED LANDLORD";
const other = "MADE UP GROCER";

function tx(overrides: Partial<CountedTransaction> = {}): CountedTransaction {
  return {
    merchantKey: shop,
    merchantSource: "counterparty",
    descriptionRaw: "Rent flat 7",
    ...overrides,
  };
}

function countsFor(transactions: CountedTransaction[], merchantKey: string) {
  return countMerchantTitles(transactions).find(
    (m) => m.merchantKey === merchantKey,
  );
}

describe("§4.2 plain pair '{n}×': every transaction of the merchant", () => {
  it("counts transfers and card payments alike, and nothing of other merchants", () => {
    const rows = [
      tx(),
      tx({ descriptionRaw: "Something else" }),
      tx({
        merchantSource: "description",
        descriptionRaw: "CARD 1234 INVENTED LANDLORD",
      }),
      tx({ merchantSource: null, descriptionRaw: null }),
      tx({ merchantKey: other }),
      tx({ merchantKey: other, merchantSource: "description" }),
    ];
    const find = indexTitleCounts(countMerchantTitles(rows));
    expect(find(shop, null)).toBe(4);
    expect(find(other, null)).toBe(2);
    expect(countsFor(rows, shop)?.transactions).toBe(4);
  });

  it("a merchant with no transactions reads 0", () => {
    const find = indexTitleCounts(countMerchantTitles([tx()]));
    expect(find("NEVER SEEN", null)).toBe(0);
    expect(find("NEVER SEEN", "RENT FLAT #")).toBe(0);
    expect(indexTitleCounts(countMerchantTitles([]))(shop, null)).toBe(0);
  });

  it("rows with no merchant key belong to no merchant", () => {
    const rows = [tx({ merchantKey: null }), tx({ merchantKey: "" }), tx()];
    const counts = countMerchantTitles(rows);
    expect(counts.map((m) => m.merchantKey)).toEqual([shop]);
    expect(counts[0]?.transactions).toBe(1);
  });
});

describe("§4.2 title pair '{n}×': transfers whose derived title key equals the pair's", () => {
  it("groups titles by deriveTitleKey (S5): digits, case and whitespace collapse to one key", () => {
    const rows = [
      tx({ descriptionRaw: "Rent  flat 7 / 01-2026" }),
      tx({ descriptionRaw: "rent flat 12 / 02-2026" }),
      tx({ descriptionRaw: "  RENT FLAT 3 / 3-2026 " }),
      tx({ descriptionRaw: "Deposit refund" }),
    ];
    const key = deriveTitleKey("Rent flat 7 / 01-2026");
    expect(key).not.toBeNull();
    const find = indexTitleCounts(countMerchantTitles(rows));
    expect(find(shop, key)).toBe(3);
    expect(find(shop, deriveTitleKey("Deposit refund"))).toBe(1);
    // The raw string is not a key: only the derived one is.
    expect(find(shop, "Rent  flat 7 / 01-2026")).toBe(0);
    const titles = countsFor(rows, shop)?.titles ?? [];
    expect(new Map(titles.map((t) => [t.titleKey, t.count]))).toEqual(
      new Map([
        [key, 3],
        [deriveTitleKey("Deposit refund"), 1],
      ]),
    );
  });

  it("card payments never produce a title key, even with a description equal to a transfer's", () => {
    const rows = [
      tx({ descriptionRaw: "Monthly fee 5" }),
      tx({ merchantSource: "description", descriptionRaw: "Monthly fee 5" }),
      tx({ merchantSource: "description", descriptionRaw: "Card only title" }),
      tx({ merchantSource: null, descriptionRaw: "Null source title" }),
    ];
    const find = indexTitleCounts(countMerchantTitles(rows));
    expect(find(shop, deriveTitleKey("Monthly fee 5"))).toBe(1);
    expect(find(shop, deriveTitleKey("Card only title"))).toBe(0);
    expect(find(shop, deriveTitleKey("Null source title"))).toBe(0);
    expect(countsFor(rows, shop)?.titles.map((t) => t.titleKey)).toEqual([
      deriveTitleKey("Monthly fee 5"),
    ]);
    expect(find(shop, null)).toBe(4);
  });

  it("a transfer with a null or blank title counts in the plain pair and in no title", () => {
    const rows = [
      tx({ descriptionRaw: null }),
      tx({ descriptionRaw: "" }),
      tx({ descriptionRaw: "   \t " }),
      tx({ descriptionRaw: "Invoice 9" }),
    ];
    const counts = countsFor(rows, shop);
    expect(counts?.transactions).toBe(4);
    expect(counts?.titles).toEqual([
      { titleKey: deriveTitleKey("Invoice 9"), count: 1 },
    ]);
    for (const t of counts?.titles ?? []) {
      expect(t.titleKey).not.toBe("");
      expect(t.titleKey).not.toBeNull();
    }
  });

  it("the same title at two merchants is counted per merchant, never pooled", () => {
    const rows = [
      tx({ descriptionRaw: "Order 1" }),
      tx({ merchantKey: other, descriptionRaw: "Order 2" }),
      tx({ merchantKey: other, descriptionRaw: "Order 3" }),
    ];
    const key = deriveTitleKey("Order 1");
    const find = indexTitleCounts(countMerchantTitles(rows));
    expect(find(shop, key)).toBe(1);
    expect(find(other, key)).toBe(2);
  });

  it("an unseen title at a known merchant reads 0", () => {
    const find = indexTitleCounts(countMerchantTitles([tx()]));
    expect(find(shop, "NO SUCH TITLE")).toBe(0);
  });

  it("title counts never exceed the plain count, and sum to the transfers that yield a key", () => {
    const rows = [
      tx({ descriptionRaw: "A 1" }),
      tx({ descriptionRaw: "A 2" }),
      tx({ descriptionRaw: "B" }),
      tx({ descriptionRaw: null }),
      tx({ merchantSource: "description", descriptionRaw: "A 3" }),
    ];
    const counts = countsFor(rows, shop);
    const sum = (counts?.titles ?? []).reduce((n, t) => n + t.count, 0);
    expect(sum).toBe(3);
    expect(counts?.transactions).toBe(5);
  });

  it("does not mutate its input", () => {
    const rows = [tx(), tx({ merchantKey: other })];
    const copy = structuredClone(rows);
    countMerchantTitles(rows);
    expect(rows).toEqual(copy);
  });
});
