// Job 4 step 2.2a (verification): "Rozróżniaj po tytule", pure rules.
// Criteria: .ai/specs/2026-09-29-job4-teach-the-app.md AC12, AC13, §6 (durable "no" is
// is_mixed = false, mixed_source = 'user'), §8 (no plain pair → mixed, no seed), S4, and job 1
// AC49 (.ai/specs/2026-09-29-job1-close-the-month.md: "the most recent other transfer at that
// merchant carrying that category (when one exists with a title key)"; §6.7: "AC49 skips any
// candidate without a title key"). Invented values only.
import { describe, expect, it } from "vitest";

import {
  isMixedTurnedOffByUser,
  type StoredPair,
  type StoredSettings,
} from "../../supabase/functions/_shared/categorise/memory.ts";
import {
  chooseSeedTitleKey,
  planSetMixed,
  type SeedCandidate,
  type SetMixedInput,
} from "../../supabase/functions/_shared/categorise/set-mixed.ts";
import { deriveTitleKey } from "../../supabase/functions/_shared/normalise/transaction.ts";

const shop = "INVENTED UTILITY CO";
const other = "FICTIONAL NEIGHBOUR";
const oldCategory = "cat-invented-bills";
const otherCategory = "cat-invented-fun";

let seq = 0;
function transfer(overrides: Partial<SeedCandidate> = {}): SeedCandidate {
  seq += 1;
  return {
    id: `00000000-0000-4000-8000-${String(seq).padStart(12, "0")}`,
    merchantKey: shop,
    merchantSource: "counterparty",
    categoryId: oldCategory,
    descriptionRaw: "Electricity invoice 101",
    resolvedDate: "2026-05-10",
    ...overrides,
  };
}

function plain(categoryId = oldCategory, merchantKey = shop): StoredPair {
  return { merchantKey, titleKey: null, categoryId, origin: "import" };
}

function settings(
  isMixed: boolean,
  mixedSource: StoredSettings["mixedSource"],
  alwaysAsk = false,
): StoredSettings {
  return { merchantKey: shop, isMixed, mixedSource, alwaysAsk };
}

function input(overrides: Partial<SetMixedInput> = {}): SetMixedInput {
  return {
    merchantKey: shop,
    on: true,
    pairs: [plain()],
    settings: null,
    transactions: [transfer()],
    ...overrides,
  };
}

describe("AC12: toggle on at a merchant that is not mixed", () => {
  it("makes it mixed with source user and seeds a title pair for the plain pair's category", () => {
    const plan = planSetMixed(
      input({
        transactions: [transfer({ descriptionRaw: "Gas bill 2026/04" })],
      }),
    );
    expect(plan.settings).toEqual({
      merchantKey: shop,
      isMixed: true,
      mixedSource: "user",
    });
    expect(plan.seed).toEqual({
      merchantKey: shop,
      titleKey: deriveTitleKey("Gas bill 2026/04"),
      categoryId: oldCategory,
      origin: "user",
    });
  });

  it("the seed is keyed with deriveTitleKey, never the raw description, and never a null key", () => {
    const plan = planSetMixed(
      input({ transactions: [transfer({ descriptionRaw: "  water  42 " })] }),
    );
    expect(plan.seed?.titleKey).toBe(deriveTitleKey("  water  42 "));
    expect(plan.seed?.titleKey).not.toBe("  water  42 ");
  });

  it("leaves the plain pair unchanged: the only pair written is the title pair", () => {
    const plan = planSetMixed(input());
    expect(plan.seed?.titleKey).not.toBeNull();
  });

  it("seeds from the most recent transfer carrying the category", () => {
    const rows = [
      transfer({ resolvedDate: "2026-03-01", descriptionRaw: "Old title" }),
      transfer({ resolvedDate: "2026-06-30", descriptionRaw: "Newest title" }),
      transfer({ resolvedDate: "2026-06-29", descriptionRaw: "Middle title" }),
    ];
    expect(planSetMixed(input({ transactions: rows })).seed?.titleKey).toBe(
      deriveTitleKey("Newest title"),
    );
    // Order of input irrelevant.
    expect(
      planSetMixed(input({ transactions: [...rows].reverse() })).seed?.titleKey,
    ).toBe(deriveTitleKey("Newest title"));
  });

  it("compares dates as dates across month and year boundaries", () => {
    const rows = [
      transfer({ resolvedDate: "2025-12-31", descriptionRaw: "Year end" }),
      transfer({ resolvedDate: "2026-01-01", descriptionRaw: "New year" }),
      transfer({ resolvedDate: "2026-01-09", descriptionRaw: "Ninth" }),
      transfer({ resolvedDate: "2026-01-10", descriptionRaw: "Tenth" }),
    ];
    expect(chooseSeedTitleKey(rows, shop, oldCategory)).toBe(
      deriveTitleKey("Tenth"),
    );
  });

  it("skips a newer transfer that yields no title key and takes the latest that does (job 1 AC49 round 2)", () => {
    const rows = [
      transfer({
        resolvedDate: "2026-04-01",
        descriptionRaw: "Qualifying title",
      }),
      transfer({ resolvedDate: "2026-05-01", descriptionRaw: null }),
      transfer({ resolvedDate: "2026-05-02", descriptionRaw: "" }),
      transfer({ resolvedDate: "2026-05-03", descriptionRaw: "    " }),
    ];
    const plan = planSetMixed(input({ transactions: rows }));
    expect(plan.seed?.titleKey).toBe(deriveTitleKey("Qualifying title"));
  });

  it("ignores transfers carrying another category, card payments, and other merchants' rows", () => {
    const rows = [
      transfer({ resolvedDate: "2026-01-01", descriptionRaw: "The right one" }),
      transfer({
        resolvedDate: "2026-09-01",
        categoryId: otherCategory,
        descriptionRaw: "Other category",
      }),
      transfer({
        resolvedDate: "2026-09-02",
        categoryId: null,
        descriptionRaw: "Uncategorised",
      }),
      transfer({
        resolvedDate: "2026-09-03",
        merchantSource: "description",
        descriptionRaw: "Card row",
      }),
      transfer({
        resolvedDate: "2026-09-04",
        merchantSource: null,
        descriptionRaw: "Null source row",
      }),
      transfer({
        resolvedDate: "2026-09-05",
        merchantKey: other,
        descriptionRaw: "Other merchant",
      }),
      transfer({
        resolvedDate: "2026-09-06",
        merchantKey: null,
        descriptionRaw: "No merchant",
      }),
    ];
    expect(planSetMixed(input({ transactions: rows })).seed?.titleKey).toBe(
      deriveTitleKey("The right one"),
    );
  });

  it("uses the plain pair of this merchant, not another merchant's", () => {
    const rows = [
      transfer({
        resolvedDate: "2026-02-01",
        categoryId: otherCategory,
        descriptionRaw: "Other cat title",
      }),
      transfer({
        resolvedDate: "2026-01-01",
        categoryId: oldCategory,
        descriptionRaw: "Own cat title",
      }),
    ];
    const pairs = [plain(otherCategory, other), plain(oldCategory)];
    const plan = planSetMixed(input({ pairs, transactions: rows }));
    expect(plan.seed).toEqual({
      merchantKey: shop,
      titleKey: deriveTitleKey("Own cat title"),
      categoryId: oldCategory,
      origin: "user",
    });
  });

  it("no seed when no transfer qualifies — still mixed by the user", () => {
    for (const rows of [
      [],
      [transfer({ descriptionRaw: null }), transfer({ descriptionRaw: " " })],
      [transfer({ categoryId: otherCategory })],
      [transfer({ merchantSource: "description" })],
      [transfer({ merchantKey: other })],
    ]) {
      const plan = planSetMixed(input({ transactions: rows }));
      expect(plan.settings).toEqual({
        merchantKey: shop,
        isMixed: true,
        mixedSource: "user",
      });
      expect(plan.seed).toBeNull();
    }
  });

  it("§8: no plain pair → mixed, no seed (title pairs alone are not a plain pair)", () => {
    for (const pairs of [
      [],
      [
        {
          merchantKey: shop,
          titleKey: "SOME TITLE",
          categoryId: oldCategory,
          origin: "user",
        } as StoredPair,
      ],
      [plain(oldCategory, other)],
    ]) {
      const plan = planSetMixed(input({ pairs, transactions: [transfer()] }));
      expect(plan.settings).toEqual({
        merchantKey: shop,
        isMixed: true,
        mixedSource: "user",
      });
      expect(plan.seed).toBeNull();
    }
  });

  it("turns back on a merchant whose mixing a member turned off ('Only the member can')", () => {
    const plan = planSetMixed(input({ settings: settings(false, "user") }));
    expect(plan.settings).toEqual({
      merchantKey: shop,
      isMixed: true,
      mixedSource: "user",
    });
    expect(plan.seed).not.toBeNull();
  });

  it("works with a settings row that is plainly not mixed (always-ask only)", () => {
    const plan = planSetMixed(input({ settings: settings(false, null, true) }));
    expect(plan.settings).toEqual({
      merchantKey: shop,
      isMixed: true,
      mixedSource: "user",
    });
  });

  it("already mixed (import, automatic or user) → nothing changes", () => {
    for (const source of ["import", "automatic", "user"] as const) {
      const plan = planSetMixed(input({ settings: settings(true, source) }));
      expect(plan).toEqual({ settings: null, seed: null });
    }
  });
});

describe("Ties on 'most recent': same date broken deterministically", () => {
  it("the same pick whatever the input order", () => {
    const a = transfer({
      id: "aaaaaaaa-0000-4000-8000-000000000001",
      resolvedDate: "2026-07-07",
      descriptionRaw: "Alpha",
    });
    const b = transfer({
      id: "bbbbbbbb-0000-4000-8000-000000000002",
      resolvedDate: "2026-07-07",
      descriptionRaw: "Bravo",
    });
    const c = transfer({
      id: "cccccccc-0000-4000-8000-000000000003",
      resolvedDate: "2026-07-07",
      descriptionRaw: "Charlie",
    });
    const perms = [
      [a, b, c],
      [a, c, b],
      [b, a, c],
      [b, c, a],
      [c, a, b],
      [c, b, a],
    ];
    const picks = new Set(
      perms.map((p) => chooseSeedTitleKey(p, shop, oldCategory)),
    );
    expect(picks.size).toBe(1);
  });

  it("matches job 1's AC49 order (transaction_date_resolved desc, then id desc; src/lib/transakcje/pick.ts)", () => {
    const low = transfer({
      id: "11111111-0000-4000-8000-000000000000",
      resolvedDate: "2026-07-07",
      descriptionRaw: "Low id",
    });
    const high = transfer({
      id: "ffffffff-0000-4000-8000-000000000000",
      resolvedDate: "2026-07-07",
      descriptionRaw: "High id",
    });
    expect(chooseSeedTitleKey([low, high], shop, oldCategory)).toBe(
      deriveTitleKey("High id"),
    );
    expect(chooseSeedTitleKey([high, low], shop, oldCategory)).toBe(
      deriveTitleKey("High id"),
    );
  });

  it("a later date still beats a higher id", () => {
    const earlyHigh = transfer({
      id: "ffffffff-0000-4000-8000-000000000000",
      resolvedDate: "2026-07-06",
      descriptionRaw: "Early",
    });
    const lateLow = transfer({
      id: "00000000-0000-4000-8000-000000000001",
      resolvedDate: "2026-07-07",
      descriptionRaw: "Late",
    });
    expect(chooseSeedTitleKey([earlyHigh, lateLow], shop, oldCategory)).toBe(
      deriveTitleKey("Late"),
    );
  });
});

describe("AC13: toggle off — the durable 'no'", () => {
  it("writes is_mixed = false, mixed_source = 'user' and no pair, whatever set it", () => {
    const states: (StoredSettings | null)[] = [
      null,
      settings(true, "import"),
      settings(true, "automatic"),
      settings(true, "user"),
      settings(false, null),
      settings(false, "user"),
      settings(true, "automatic", true),
    ];
    for (const s of states) {
      const plan = planSetMixed(
        input({ on: false, settings: s, transactions: [transfer()] }),
      );
      expect(plan.settings).toEqual({
        merchantKey: shop,
        isMixed: false,
        mixedSource: "user",
      });
      expect(plan.seed).toBeNull();
    }
  });

  it("the written state is what job 1 reads as 'turned off by a member'", () => {
    const plan = planSetMixed(
      input({ on: false, settings: settings(true, "automatic") }),
    );
    const w = plan.settings;
    expect(w).not.toBeNull();
    expect(
      isMixedTurnedOffByUser({
        merchantKey: w!.merchantKey,
        isMixed: w!.isMixed,
        mixedSource: w!.mixedSource,
        alwaysAsk: true,
      }),
    ).toBe(true);
  });

  it("does not touch always_ask (the write carries no such field)", () => {
    const plan = planSetMixed(
      input({ on: false, settings: settings(true, "import", true) }),
    );
    expect(plan.settings).not.toHaveProperty("alwaysAsk");
  });
});

describe("purity", () => {
  it("does not mutate its input", () => {
    const i = input({
      settings: settings(false, "user"),
      transactions: [transfer(), transfer({ resolvedDate: "2026-01-01" })],
    });
    const copy = structuredClone(i);
    planSetMixed(i);
    planSetMixed({ ...i, on: false });
    expect(i).toEqual(copy);
  });
});
