import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  lookupCategoryId,
  planMerchantCategories,
} from "../../supabase/functions/_shared/categorise/lookup.ts";
import { chunk, postgrestInList } from "../../supabase/functions/_shared/categorise/postgrest.ts";

describe("AC12 and AC13 — the category lookup decision", () => {
  const plain = "invented-plain-category";
  const titled = "invented-title-category";
  const findPair = (merchant: string, title: string | null) =>
    merchant === "INVENTED SHOP" && title === null ? plain
      : merchant === "INVENTED SHOP" && title === "INVOICE #" ? titled
      : null;

  it("uses a plain pair for cards and transfers at non-mixed merchants", () => {
    for (const merchantSource of ["description", "counterparty"] as const) {
      expect(lookupCategoryId({ merchantKey: "INVENTED SHOP", merchantSource,
        descriptionRaw: "Invoice 943", settings: { isMixed: false, alwaysAsk: false },
        findPair })).toBe(plain);
    }
  });

  it("uses only a title pair for mixed transfers, normalising digit runs and whitespace", () => {
    const settings = { isMixed: true, alwaysAsk: false };
    expect(lookupCategoryId({ merchantKey: "INVENTED SHOP", merchantSource: "counterparty",
      descriptionRaw: "  invoice  12345  ", settings, findPair })).toBe(titled);
    expect(lookupCategoryId({ merchantKey: "INVENTED SHOP", merchantSource: "counterparty",
      descriptionRaw: "Unseen 12345", settings, findPair })).toBeNull();
    expect(lookupCategoryId({ merchantKey: "INVENTED SHOP", merchantSource: "counterparty",
      descriptionRaw: null, settings, findPair })).toBeNull();
  });

  it("uses the plain pair for a card at a mixed merchant, but never for always-ask", () => {
    expect(lookupCategoryId({ merchantKey: "INVENTED SHOP", merchantSource: "description",
      descriptionRaw: "anything", settings: { isMixed: true, alwaysAsk: false },
      findPair })).toBe(plain);
    for (const merchantSource of ["description", "counterparty"] as const) {
      expect(lookupCategoryId({ merchantKey: "INVENTED SHOP", merchantSource,
        descriptionRaw: "Invoice 123", settings: { isMixed: true, alwaysAsk: true },
        findPair })).toBeNull();
    }
  });

  it("leaves a missing merchant or missing pair out of every assignment", () => {
    expect(planMerchantCategories([
      { id: "no-key", merchantKey: null, merchantSource: null, descriptionRaw: null },
      { id: "no-pair", merchantKey: "ABSENT", merchantSource: "description", descriptionRaw: "Absent" },
    ], [], [])).toEqual([]);
  });
});

describe("bank-text filter and bulk boundaries", () => {
  it("quotes and escapes merchant keys before a PostgREST in filter", () => {
    expect(postgrestInList(['A"B', "A,B", "A(B)", "A\\B", "ŻÓŁĆ"]))
      .toBe('("A\\"B","A,B","A(B)","A\\\\B","ŻÓŁĆ")');
  });

  it("keeps every item once when crossing 20-key and 50-id chunks", () => {
    for (const [size, count] of [[20, 21], [50, 55]] as const) {
      const items = Array.from({ length: count }, (_, i) => `invented-${i}`);
      const parts = chunk(items, size);
      expect(parts.every((part) => part.length <= size)).toBe(true);
      expect(parts.flat()).toEqual(items);
    }
  });
});

describe("AC14 — the write itself must refuse a category that arrived meanwhile", () => {
  it("guards the category update in its own statement, not merely in a prior read", () => {
    const sourcePath = process.env.FINHUB_VERIFY_SYNC_SOURCE ?? fileURLToPath(
      new URL("../../supabase/functions/sync/index.ts", import.meta.url),
    );
    const source = readFileSync(sourcePath, "utf8");
    const update = source.match(/\.update\(\{\s*category_id:[^;]+;/)?.[0];
    expect(update, "the sync's category write statement").toBeDefined();
    expect(update).toMatch(/\.is\("category_id",\s*null\)/);
  });
});
