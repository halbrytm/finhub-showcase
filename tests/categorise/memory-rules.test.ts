import { describe, expect, it } from "vitest";

import {
  isMixedTurnedOffByUser,
  planPick,
  type MerchantMemory,
  type PickedTransaction,
  type StoredPair,
  type StoredSettings,
} from "../../supabase/functions/_shared/categorise/memory.ts";

const merchant = "FICTIONAL WORKSHOP";
const oldCategory = "invented-household";
const chosenCategory = "invented-travel";

function row(overrides: Partial<PickedTransaction> = {}): PickedTransaction {
  return {
    id: "picked-1",
    origin: "bank",
    merchantKey: merchant,
    merchantSource: "counterparty",
    descriptionRaw: "Workshop invoice 123",
    currentCategoryId: oldCategory,
    currentCategorySource: "merchant",
    ...overrides,
  };
}

function pair(titleKey: string | null, categoryId = oldCategory, origin: "import" | "user" = "import"): StoredPair {
  return { merchantKey: merchant, titleKey, categoryId, origin };
}

function settings(overrides: Partial<StoredSettings> = {}): StoredSettings {
  return { merchantKey: merchant, isMixed: false, mixedSource: null, alwaysAsk: false, ...overrides };
}

function memory(overrides: Partial<MerchantMemory> = {}): MerchantMemory {
  return { merchantKey: merchant, pairs: [], settings: null, otherTransferDescription: null, ...overrides };
}

describe("§6.7 memory-write rules", () => {
  it("AC19: a remembered card or null-source row replaces the plain pair, never the mixed flag; off writes no pair", () => {
    for (const merchantSource of ["description", null] as const) {
      const input = {
        categoryId: chosenCategory,
        transactions: [row({ merchantSource })],
        merchants: [memory({ pairs: [pair(null)], settings: settings({ isMixed: true, mixedSource: "user", alwaysAsk: true }) })],
      };
      const on = planPick({ ...input, remember: true });
      expect(on.writes.pairs).toEqual([{ merchantKey: merchant, titleKey: null, categoryId: chosenCategory, origin: "user", sourceIds: ["picked-1"] }]);
      expect(on.prior.pairs).toEqual([{ merchantKey: merchant, titleKey: null, pair: { categoryId: oldCategory, origin: "import" } }]);
      expect(on.writes.mixed).toEqual([]);
      expect(on.prior.settings).toEqual([]);
      const off = planPick({ ...input, remember: false });
      expect(off.writes.pairs).toEqual([]);
      expect(off.prior.pairs).toEqual([]);
      expect(off.writes.mixed).toEqual([]);
    }
  });

  it("AC20: a mixed transfer remembers only its normalised title; a null title writes nothing", () => {
    const state = memory({
      pairs: [pair(null), pair("WORKSHOP INVOICE #", "invented-previous-title")],
      settings: settings({ isMixed: true, mixedSource: "automatic" }),
    });
    const result = planPick({ categoryId: chosenCategory, remember: true, transactions: [row()], merchants: [state] });
    expect(result.writes.pairs).toEqual([{ merchantKey: merchant, titleKey: "WORKSHOP INVOICE #", categoryId: chosenCategory, origin: "user", sourceIds: ["picked-1"] }]);
    expect(result.prior.pairs).toEqual([{ merchantKey: merchant, titleKey: "WORKSHOP INVOICE #", pair: { categoryId: "invented-previous-title", origin: "import" } }]);
    expect(result.writes.mixed).toEqual([]);
    for (const descriptionRaw of [null, " \t "]) {
      const noTitle = planPick({ categoryId: chosenCategory, remember: true, transactions: [row({ descriptionRaw })], merchants: [state] });
      expect(noTitle.writes.pairs).toEqual([]);
      expect(noTitle.prior.pairs).toEqual([]);
    }
  });

  it("AC47: a non-mixed transfer with no plain pair remembers one plain pair and no flag", () => {
    const result = planPick({ categoryId: chosenCategory, remember: true, transactions: [row()], merchants: [memory()] });
    expect(result.writes.pairs).toEqual([{ merchantKey: merchant, titleKey: null, categoryId: chosenCategory, origin: "user", sourceIds: ["picked-1"] }]);
    expect(result.prior.pairs).toEqual([{ merchantKey: merchant, titleKey: null, pair: null }]);
    expect(result.writes.mixed).toEqual([]);
    expect(result.prior.settings).toEqual([]);
  });

  it("AC21: even with a duplicate selected id, only distinct picked transactions are changed", () => {
    const first = row();
    const second = row({ id: "picked-2", currentCategoryId: null, currentCategorySource: null });
    const duplicate = row({ id: "picked-1", currentCategoryId: "invented-stale-duplicate", currentCategorySource: "manual", descriptionRaw: "Different duplicate title" });
    const result = planPick({ categoryId: chosenCategory, remember: true, transactions: [first, duplicate, second], merchants: [memory()] });
    // An unpicked third row at the same merchant is deliberately absent from the input.
    expect(result.writes.transactions).toEqual([
      { transactionId: "picked-1", categoryId: chosenCategory, categorySource: "manual" },
      { transactionId: "picked-2", categoryId: chosenCategory, categorySource: "manual" },
    ]);
    expect(result.prior.transactions).toEqual([
      { transactionId: "picked-1", categoryId: oldCategory, categorySource: "merchant" },
      { transactionId: "picked-2", categoryId: null, categorySource: null },
    ]);
  });

  it("AC22: toggle off writes no pair unless AC49 seeds the old transfer category", () => {
    for (const merchantSource of ["description", "counterparty"] as const) {
      const result = planPick({ categoryId: chosenCategory, remember: false, transactions: [row({ merchantSource })], merchants: [memory()] });
      expect(result.writes.pairs).toEqual([]);
      expect(result.prior.pairs).toEqual([]);
    }
    const mixed = planPick({ categoryId: chosenCategory, remember: false, transactions: [row()], merchants: [memory({ pairs: [pair(null)], settings: settings({ isMixed: true, mixedSource: "automatic" }) })] });
    expect(mixed.writes.pairs).toEqual([]);
    const conflict = planPick({ categoryId: chosenCategory, remember: false, transactions: [row()], merchants: [memory({ pairs: [pair(null)], otherTransferDescription: "Old bill 45" })] });
    expect(conflict.writes.pairs).toEqual([{ merchantKey: merchant, titleKey: "OLD BILL #", categoryId: oldCategory, origin: "user", sourceIds: ["picked-1"] }]);
  });

  it("AC23: cash, null-key and empty-key rows create neither pair nor mixed flag, even when remembered", () => {
    for (const overrides of [{ origin: "manual" as const }, { merchantKey: null }, { merchantKey: "" }]) {
      const result = planPick({ categoryId: chosenCategory, remember: true, transactions: [row(overrides)], merchants: [memory({ pairs: [pair(null)] })] });
      expect(result.writes.pairs).toEqual([]);
      expect(result.writes.mixed).toEqual([]);
      expect(result.prior.pairs).toEqual([]);
      expect(result.prior.settings).toEqual([]);
      expect(result.writes.transactions).toHaveLength(1);
    }
  });

  it("AC24: conflicting transfer marks mixed automatically whether toggle is on or off, preserving plain pair", () => {
    for (const remember of [true, false]) {
      const result = planPick({ categoryId: chosenCategory, remember, transactions: [row()], merchants: [memory({ pairs: [pair(null)], settings: settings({ alwaysAsk: true }) })] });
      expect(result.writes.mixed).toEqual([{ merchantKey: merchant, isMixed: true, mixedSource: "automatic", sourceIds: ["picked-1"] }]);
      expect(result.prior.settings).toEqual([{ merchantKey: merchant, settings: { isMixed: false, mixedSource: null } }]);
      expect(result.writes.pairs).not.toContainEqual(expect.objectContaining({ titleKey: null }));
    }
    const sameCategory = planPick({ categoryId: oldCategory, remember: true, transactions: [row()], merchants: [memory({ pairs: [pair(null)] })] });
    expect(sameCategory.writes.mixed).toEqual([]);
    expect(sameCategory.writes.pairs).toEqual([]);
  });

  it("AC24 exemption: a member's mixed-off setting cannot be overridden", () => {
    const userOff = settings({ isMixed: false, mixedSource: "user" });
    expect(isMixedTurnedOffByUser(userOff)).toBe(true);
    for (const remember of [true, false]) {
      const result = planPick({ categoryId: chosenCategory, remember, transactions: [row()], merchants: [memory({ pairs: [pair(null)], settings: userOff, otherTransferDescription: "Old bill 45" })] });
      expect(result.writes.mixed).toEqual([]);
      expect(result.prior.settings).toEqual([]);
      expect(result.writes.pairs).toEqual(remember
        ? [{ merchantKey: merchant, titleKey: null, categoryId: chosenCategory, origin: "user", sourceIds: ["picked-1"] }]
        : []);
      expect(result.prior.pairs).toEqual(remember
        ? [{ merchantKey: merchant, titleKey: null, pair: { categoryId: oldCategory, origin: "import" } }]
        : []);
    }
  });

  it("§6.7 turned-off rows precede even the same-category row; on rewrites origin and off does not", () => {
    const state = memory({ pairs: [pair(null)], settings: settings({ mixedSource: "user" }), otherTransferDescription: "Fixed bill 91" });
    for (const remember of [true, false]) {
      const result = planPick({ categoryId: oldCategory, remember, transactions: [row()], merchants: [state] });
      expect(result.writes.pairs).toEqual(remember
        ? [{ merchantKey: merchant, titleKey: null, categoryId: oldCategory, origin: "user", sourceIds: ["picked-1"] }]
        : []);
      expect(result.prior.pairs).toEqual(remember
        ? [{ merchantKey: merchant, titleKey: null, pair: { categoryId: oldCategory, origin: "import" } }]
        : []);
      expect(result.writes.mixed).toEqual([]);
      expect(result.prior.settings).toEqual([]);
    }
  });

  it("§6.7 turned-off merchant without a plain pair writes one only when remembered", () => {
    const state = memory({ settings: settings({ mixedSource: "user" }), otherTransferDescription: "Old bill 45" });
    for (const remember of [true, false]) {
      const result = planPick({ categoryId: chosenCategory, remember, transactions: [row()], merchants: [state] });
      expect(result.writes.pairs).toEqual(remember
        ? [{ merchantKey: merchant, titleKey: null, categoryId: chosenCategory, origin: "user", sourceIds: ["picked-1"] }]
        : []);
      expect(result.prior.pairs).toEqual(remember
        ? [{ merchantKey: merchant, titleKey: null, pair: null }]
        : []);
      expect(result.writes.mixed).toEqual([]);
      expect(result.prior.settings).toEqual([]);
    }
  });

  it("AC24: null, automatic and import sources are not a member's mixed-off choice", () => {
    for (const mixedSource of [null, "automatic", "import"] as const) {
      const state = settings({ mixedSource });
      expect(isMixedTurnedOffByUser(state)).toBe(false);
      const result = planPick({ categoryId: chosenCategory, remember: false, transactions: [row()], merchants: [memory({ pairs: [pair(null)], settings: state })] });
      expect(result.writes.mixed).toEqual([{ merchantKey: merchant, isMixed: true, mixedSource: "automatic", sourceIds: ["picked-1"] }]);
      expect(result.prior.settings).toEqual([{ merchantKey: merchant, settings: { isMixed: false, mixedSource } }]);
      expect(result.writes.pairs).toEqual([]);
    }
  });

  it("§6.7 turned-off merchant with no title key still follows its two rows", () => {
    const state = memory({ pairs: [pair(null)], settings: settings({ mixedSource: "user" }), otherTransferDescription: "Old bill 45" });
    for (const remember of [true, false]) {
      const result = planPick({ categoryId: chosenCategory, remember, transactions: [row({ descriptionRaw: null })], merchants: [state] });
      expect(result.writes.pairs).toEqual(remember
        ? [{ merchantKey: merchant, titleKey: null, categoryId: chosenCategory, origin: "user", sourceIds: ["picked-1"] }]
        : []);
      expect(result.writes.mixed).toEqual([]);
      expect(result.prior.settings).toEqual([]);
    }
  });

  it("§6.7 bulk: two turned-off transfers share one plain write and prior; other merchants follow their own rows", () => {
    const cardMerchant = "INVENTED BULK CARD";
    const result = planPick({
      categoryId: chosenCategory,
      remember: true,
      transactions: [
        row({ id: "first-transfer", descriptionRaw: "First transfer 1" }),
        row({ id: "second-transfer", descriptionRaw: "Second transfer 2" }),
        row({ id: "card", merchantKey: cardMerchant, merchantSource: "description" }),
        row({ id: "not-remembered", merchantKey: "INVENTED OTHER CARD", merchantSource: "description", remember: false }),
      ],
      merchants: [memory({ pairs: [pair(null)], settings: settings({ mixedSource: "user" }), otherTransferDescription: "Old bill 45" })],
    });
    expect(result.writes.transactions.map((write) => write.transactionId)).toEqual(["first-transfer", "second-transfer", "card", "not-remembered"]);
    expect(result.writes.pairs).toEqual([
      { merchantKey: merchant, titleKey: null, categoryId: chosenCategory, origin: "user", sourceIds: ["first-transfer", "second-transfer"] },
      { merchantKey: cardMerchant, titleKey: null, categoryId: chosenCategory, origin: "user", sourceIds: ["card"] },
    ]);
    expect(result.prior.pairs).toEqual([
      { merchantKey: merchant, titleKey: null, pair: { categoryId: oldCategory, origin: "import" } },
      { merchantKey: cardMerchant, titleKey: null, pair: null },
    ]);
    expect(result.writes.mixed).toEqual([]);
    expect(result.prior.settings).toEqual([]);
  });

  it("AC49: seeds the old category from the other transfer's title; null candidate cannot seed", () => {
    const base = { categoryId: chosenCategory, transactions: [row()], merchants: [memory({ pairs: [pair(null)], otherTransferDescription: "Fixed rent 999" })] };
    const result = planPick({ ...base, remember: true });
    expect(result.writes.pairs).toEqual([
      { merchantKey: merchant, titleKey: "FIXED RENT #", categoryId: oldCategory, origin: "user", sourceIds: ["picked-1"] },
      { merchantKey: merchant, titleKey: "WORKSHOP INVOICE #", categoryId: chosenCategory, origin: "user", sourceIds: ["picked-1"] },
    ]);
    expect(result.prior.pairs).toEqual([
      { merchantKey: merchant, titleKey: "FIXED RENT #", pair: null },
      { merchantKey: merchant, titleKey: "WORKSHOP INVOICE #", pair: null },
    ]);
    for (const otherTransferDescription of [null, " \n "]) {
      const noSeed = planPick({ categoryId: chosenCategory, remember: false, transactions: [row()], merchants: [memory({ pairs: [pair(null)], otherTransferDescription })] });
      expect(noSeed.writes.pairs).toEqual([]);
      expect(noSeed.writes.mixed).toHaveLength(1);
    }
    const noOwnTitle = planPick({ categoryId: chosenCategory, remember: true, transactions: [row({ descriptionRaw: " \t " })], merchants: [memory({ pairs: [pair(null)], otherTransferDescription: "Fixed rent 999" })] });
    expect(noOwnTitle.writes.pairs).toEqual([{ merchantKey: merchant, titleKey: "FIXED RENT #", categoryId: oldCategory, origin: "user", sourceIds: ["picked-1"] }]);
    expect(noOwnTitle.writes.mixed).toHaveLength(1);
  });

  it("§6.7 collision: the picked row wins when the old and new title keys coincide", () => {
    const result = planPick({ categoryId: chosenCategory, remember: true, transactions: [row()], merchants: [memory({ pairs: [pair(null)], otherTransferDescription: "Workshop invoice 777" })] });
    expect(result.writes.pairs).toEqual([{ merchantKey: merchant, titleKey: "WORKSHOP INVOICE #", categoryId: chosenCategory, origin: "user", sourceIds: ["picked-1"] }]);
    expect(result.prior.pairs).toEqual([{ merchantKey: merchant, titleKey: "WORKSHOP INVOICE #", pair: null }]);
    const off = planPick({ categoryId: chosenCategory, remember: false, transactions: [row()], merchants: [memory({ pairs: [pair(null)], otherTransferDescription: "Workshop invoice 777" })] });
    expect(off.writes.pairs).toEqual([{ merchantKey: merchant, titleKey: "WORKSHOP INVOICE #", categoryId: oldCategory, origin: "user", sourceIds: ["picked-1"] }]);
  });

  it("§6.7 bulk: each later row sees earlier writes, while cash and card follow their own rules", () => {
    const result = planPick({
      categoryId: chosenCategory,
      remember: true,
      transactions: [
        row({ id: "cash", origin: "manual" }),
        row({ id: "first", descriptionRaw: "First title 1" }),
        row({ id: "second", descriptionRaw: "Second title 2" }),
        row({ id: "card", merchantKey: "FICTIONAL CARD", merchantSource: "description" }),
      ],
      merchants: [memory({ pairs: [pair(null)], otherTransferDescription: "Old title 3" })],
    });
    expect(result.writes.transactions.map((write) => write.transactionId)).toEqual(["cash", "first", "second", "card"]);
    expect(result.writes.mixed).toEqual([{ merchantKey: merchant, isMixed: true, mixedSource: "automatic", sourceIds: ["first", "second"] }]);
    expect(result.writes.pairs).toEqual([
      { merchantKey: merchant, titleKey: "OLD TITLE #", categoryId: oldCategory, origin: "user", sourceIds: ["first", "second"] },
      { merchantKey: merchant, titleKey: "FIRST TITLE #", categoryId: chosenCategory, origin: "user", sourceIds: ["first", "second"] },
      { merchantKey: merchant, titleKey: "SECOND TITLE #", categoryId: chosenCategory, origin: "user", sourceIds: ["first", "second"] },
      { merchantKey: "FICTIONAL CARD", titleKey: null, categoryId: chosenCategory, origin: "user", sourceIds: ["card"] },
    ]);
  });

  it("§4.4/§6.7 bulk: a row-level false can only turn remembering off", () => {
    const base = {
      categoryId: chosenCategory,
      transactions: [row({ merchantSource: "description", remember: false })],
      merchants: [memory()],
    };
    const gatedOn = planPick({ ...base, remember: true });
    const gatedOff = planPick({ ...base, remember: false });
    for (const result of [gatedOn, gatedOff]) {
      expect(result.writes.transactions).toEqual([
        { transactionId: "picked-1", categoryId: chosenCategory, categorySource: "manual" },
      ]);
      expect(result.writes.pairs).toEqual([]);
      expect(result.writes.mixed).toEqual([]);
    }
    const explicitTrueButGlobalOff = planPick({
      ...base, remember: false, transactions: [row({ merchantSource: "description", remember: true })],
    });
    expect(explicitTrueButGlobalOff.writes.pairs).toEqual([]);
    const eligibleOn = planPick({
      ...base, remember: true, transactions: [row({ merchantSource: "description" })],
    });
    expect(eligibleOn.writes.pairs).toEqual([
      { merchantKey: merchant, titleKey: null, categoryId: chosenCategory, origin: "user", sourceIds: ["picked-1"] },
    ]);
  });

  it("AC24/§6.7 bulk: a gated title-less transfer still marks a conflicting merchant mixed", () => {
    const result = planPick({
      categoryId: chosenCategory,
      remember: true,
      transactions: [row({ descriptionRaw: null, remember: false })],
      merchants: [memory({ pairs: [pair(null)], otherTransferDescription: "Old standing order 42" })],
    });
    expect(result.writes.transactions).toEqual([
      { transactionId: "picked-1", categoryId: chosenCategory, categorySource: "manual" },
    ]);
    expect(result.writes.mixed).toEqual([
      { merchantKey: merchant, isMixed: true, mixedSource: "automatic", sourceIds: ["picked-1"] },
    ]);
    expect(result.writes.pairs).toEqual([
      { merchantKey: merchant, titleKey: "OLD STANDING ORDER #", categoryId: oldCategory, origin: "user", sourceIds: ["picked-1"] },
    ]);
    expect(result.prior.settings).toEqual([{ merchantKey: merchant, settings: null }]);
  });

  it("AC26 prior: a pair written twice in one pick restores its original value, and nothing untouched", () => {
    const initial = pair("SAME TITLE #", "invented-earlier", "import");
    const result = planPick({
      categoryId: chosenCategory,
      remember: true,
      transactions: [row({ id: "first", descriptionRaw: "Same title 12" }), row({ id: "second", descriptionRaw: "Same title 34" })],
      merchants: [memory({ pairs: [pair(null), initial, pair("UNTOUCHED #")], otherTransferDescription: "Old title 7" })],
    });
    expect(result.writes.pairs.filter((write) => write.titleKey === "SAME TITLE #")).toEqual([
      { merchantKey: merchant, titleKey: "SAME TITLE #", categoryId: chosenCategory, origin: "user", sourceIds: ["first", "second"] },
    ]);
    expect(result.prior.pairs.filter((entry) => entry.titleKey === "SAME TITLE #")).toEqual([
      { merchantKey: merchant, titleKey: "SAME TITLE #", pair: { categoryId: "invented-earlier", origin: "import" } },
    ]);
    expect(result.prior.pairs.map((entry) => entry.titleKey)).toEqual(["OLD TITLE #", "SAME TITLE #"]);
    expect(result.prior.settings).toEqual([{ merchantKey: merchant, settings: null }]);
    expect(result.prior.transactions.map((entry) => entry.transactionId)).toEqual(["first", "second"]);
  });
});
