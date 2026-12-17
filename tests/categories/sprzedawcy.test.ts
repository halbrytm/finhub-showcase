/**
 * Job 4 step 2.2 verifier: the pure rows, chips and words of Sprzedawcy
 * (`_shared/categories/sprzedawcy.ts`), from spec §4.2, §9, AC9 and AC17's own words.
 * Every merchant, title, category and member below is invented.
 */
import { describe, expect, it } from "vitest";
import {
  ALWAYS_ASK_TEXT,
  buildRows,
  chipCounts,
  chipLabel,
  countRows,
  countText,
  filterRows,
  merchantKind,
  MIXED_TEXT,
  sprzedawcySummary,
  titleLine,
  type BuildRowsInput,
  type Chip,
  type SprzedawcaRow,
} from "../../supabase/functions/_shared/categories/sprzedawcy.ts";
import { countMerchantTitles } from "../../supabase/functions/_shared/categorise/title-counts.ts";

const me = "invented-member-a";
const other = "invented-member-b";
const CHIPS: Chip[] = ["wszyscy", "karta", "przelewy", "twoje"];

const base: BuildRowsInput = {
  pairs: [
    { id: "plain", merchantKey: "TRANSFER", titleKey: null, categoryId: "food", origin: "import", updatedBy: null },
    { id: "alpha", merchantKey: "TRANSFER", titleKey: "ALFA", categoryId: "food", origin: "user", updatedBy: me },
    { id: "beta", merchantKey: "TRANSFER", titleKey: "BETA", categoryId: "fuel", origin: "user", updatedBy: other },
    { id: "card", merchantKey: "CARD", titleKey: null, categoryId: "food", origin: "user", updatedBy: me },
  ],
  settings: [
    { merchantKey: "TRANSFER", isMixed: true, mixedSource: "user", alwaysAsk: true, updatedBy: me },
    { merchantKey: "AUTO", isMixed: true, mixedSource: "automatic", alwaysAsk: false, updatedBy: other },
    { merchantKey: "ASK", isMixed: false, mixedSource: null, alwaysAsk: true, updatedBy: null },
    { merchantKey: "NO", isMixed: false, mixedSource: "user", alwaysAsk: false, updatedBy: me },
  ],
  merchants: [
    { merchantKey: "TRANSFER", displayName: "Żaba przelewy", merchantSource: "counterparty" },
    { merchantKey: "CARD", displayName: "Ącki karta", merchantSource: "description" },
    { merchantKey: "AUTO", displayName: null, merchantSource: null },
  ],
  counts: [
    { merchantKey: "TRANSFER", transactions: 8, titles: [{ titleKey: "ALFA", count: 2 }, { titleKey: "BETA", count: 3 }] },
    { merchantKey: "CARD", transactions: 4, titles: [] },
  ],
  categories: [{ id: "food", name: "Jedzenie", colorGroup: "dom" }, { id: "fuel", name: "Paliwo", colorGroup: "auto" }],
  profiles: new Map([[other, "Druga Wymyślona"]]),
  currentUserId: me,
};

const row = (rows: SprzedawcaRow[], key: string) => {
  const found = rows.find((r) => r.key === key);
  if (found === undefined) throw new Error(`no row ${key}`);
  return found;
};

describe("AC9: one row per pair and one per settings-only merchant", () => {
  it("lists every plain and title pair (even under always-ask), plus only settings-only memory", () => {
    const rows = buildRows(base);
    expect(rows.map((r) => r.key).sort()).toEqual(["alpha", "beta", "card", "plain", "settings:ASK", "settings:AUTO"]);
    // A merchant with a plain pair, two title pairs and always-ask: three rows, not four.
    expect(rows.filter((r) => r.merchantKey === "TRANSFER")).toHaveLength(3);
    expect(rows.filter((r) => r.merchantKey === "TRANSFER").every((r) => r.alwaysAsk)).toBe(true);
    // A member's "no" alone is not memory the screen lists (gap choice, accepted).
    expect(rows.some((r) => r.merchantKey === "NO")).toBe(false);
  });

  it("'{n}×': all the merchant's transactions for a plain pair, only that title's for a title pair", () => {
    const rows = buildRows(base);
    expect(row(rows, "plain").count).toBe(8);
    expect(row(rows, "alpha").count).toBe(2);
    expect(row(rows, "beta").count).toBe(3);
    expect(row(rows, "card").count).toBe(4);
    expect(row(rows, "settings:AUTO").count).toBe(0);
    expect(countText(8)).toBe("8×");
  });

  it("'{n}×' derives the title with deriveTitleKey: digits and case do not split a standing order", () => {
    const counted = countMerchantTitles([
      { merchantKey: "RENT", merchantSource: "counterparty", descriptionRaw: "Czynsz 01/2026" },
      { merchantKey: "RENT", merchantSource: "counterparty", descriptionRaw: "CZYNSZ  02/2026" },
      { merchantKey: "RENT", merchantSource: "counterparty", descriptionRaw: "Kaucja" },
      // A card payment at the same key counts for the plain pair, never for a title.
      { merchantKey: "RENT", merchantSource: "description", descriptionRaw: "Czynsz 03/2026" },
    ]);
    const rows = buildRows({
      ...base,
      pairs: [
        { id: "rent", merchantKey: "RENT", titleKey: null, categoryId: "food", origin: "import", updatedBy: null },
        { id: "rent-t", merchantKey: "RENT", titleKey: "CZYNSZ #/#", categoryId: "food", origin: "user", updatedBy: me },
        { id: "rent-x", merchantKey: "RENT", titleKey: "NIGDY", categoryId: "food", origin: "user", updatedBy: me },
      ],
      settings: [],
      counts: counted,
    });
    expect(row(rows, "rent").count).toBe(4);
    expect(row(rows, "rent-t").count).toBe(2);
    expect(row(rows, "rent-x").count).toBe(0);
  });

  it("kind from the latest transaction's merchant_source: counterparty is Przelewy; description, null or none is Karta", () => {
    expect(merchantKind("counterparty")).toBe("przelewy");
    expect(merchantKind("description")).toBe("karta");
    expect(merchantKind(null)).toBe("karta");
    expect(merchantKind(undefined)).toBe("karta");
    const rows = buildRows(base);
    expect(row(rows, "plain").kind).toBe("przelewy");
    expect(row(rows, "card").kind).toBe("karta");
    expect(row(rows, "settings:AUTO").kind).toBe("karta"); // null source
    expect(row(rows, "settings:ASK").kind).toBe("karta"); // no transactions at all
  });

  it("each chip's count equals the rows that chip shows, with and without a search", () => {
    const rows = buildRows(base);
    for (const query of ["", "żaba", "zaba", "ALFA", "jedzenie", "absent"]) {
      const counts = chipCounts(rows, query);
      for (const chip of CHIPS) expect(counts[chip]).toBe(filterRows(rows, chip, query).length);
    }
    expect(chipCounts(rows, "")).toEqual({ wszyscy: 6, karta: 3, przelewy: 3, twoje: 3 });
    expect(filterRows(rows, "przelewy", "").every((r) => r.kind === "przelewy")).toBe(true);
    expect(filterRows(rows, "karta", "").every((r) => r.kind === "karta")).toBe(true);
  });

  it("Twoje is exactly origin user; an import pair and an automatic merchant are not in it", () => {
    const rows = buildRows(base);
    expect(filterRows(rows, "twoje", "").map((r) => r.key).sort()).toEqual(["alpha", "beta", "card"]);
  });

  it("only Wszyscy carries its number (§4.2, as built)", () => {
    expect(chipLabel("wszyscy", "Wszyscy", 6)).toBe("Wszyscy · 6");
    expect(chipLabel("karta", "Karta", 3)).toBe("Karta");
    expect(chipLabel("twoje", "Twoje", 3)).toBe("Twoje");
  });

  it("Więcej's number equals the Wszyscy count", () => {
    expect(countRows(base.pairs, base.settings)).toBe(chipCounts(buildRows(base), "").wszyscy);
    expect(countRows([], [])).toBe(0);
    expect(buildRows({ ...base, pairs: [], settings: [] })).toEqual([]);
  });
});

describe("§4.2 row content", () => {
  it("title line, always-ask text, mieszany only for a settings-only mixed row", () => {
    expect(titleLine("ALFA")).toBe("tytuł: ALFA");
    expect(ALWAYS_ASK_TEXT).toBe("— zawsze pytaj");
    expect(MIXED_TEXT).toBe("mieszany");
    const rows = buildRows(base);
    expect(row(rows, "alpha")).toMatchObject({ titleKey: "ALFA", categoryName: "Jedzenie", alwaysAsk: true });
    expect(row(rows, "plain")).toMatchObject({ titleKey: null, categoryName: "Jedzenie" });
    expect(row(rows, "settings:AUTO")).toMatchObject({ pairId: null, isMixed: true, categoryName: null });
    expect(row(rows, "settings:ASK")).toMatchObject({ pairId: null, isMixed: false, alwaysAsk: true });
  });

  it("who taught it: z importu for import, Ty for me, the other member's name otherwise", () => {
    const rows = buildRows(base);
    expect(row(rows, "plain").taughtBy).toBe("z importu");
    expect(row(rows, "alpha").taughtBy).toBe("Ty");
    expect(row(rows, "beta").taughtBy).toBe("Druga Wymyślona");
  });

  it("gap choices as built: an unreadable profile reads 'druga osoba'; a settings row with no author reads 'z importu'", () => {
    const rows = buildRows({ ...base, profiles: new Map() });
    expect(row(rows, "beta").taughtBy).toBe("druga osoba");
    expect(row(rows, "settings:ASK")).toMatchObject({ taughtBy: "z importu", origin: "import" });
  });

  it("AC17: an automatically mixed settings-only merchant reads 'automatycznie', and a user pair never reads 'z importu'", () => {
    const rows = buildRows(base);
    expect(row(rows, "settings:AUTO").taughtBy).toBe("automatycznie");
    expect(row(rows, "settings:AUTO").origin).not.toBe("user");
    for (const r of rows.filter((x) => x.pairId !== null && x.origin === "user")) expect(r.taughtBy).not.toBe("z importu");
  });

  it("the display name is the latest transaction's; the key stands in when there is none", () => {
    const rows = buildRows(base);
    expect(row(rows, "plain").displayName).toBe("Żaba przelewy");
    expect(row(rows, "settings:ASK").displayName).toBe("ASK");
  });

  it("order: Polish collation by name, the plain pair before its title pairs, then by title", () => {
    const names = ["Zebra", "Łoś", "Lis", "Ćma", "Cyna", "Dąb"];
    const rows = buildRows({
      ...base,
      settings: [],
      counts: [],
      pairs: [
        ...names.map((name) => ({ id: name, merchantKey: name.toUpperCase(), titleKey: null, categoryId: "food", origin: "import" as const, updatedBy: null })),
        { id: "z-title-b", merchantKey: "ZEBRA", titleKey: "BETA", categoryId: "food", origin: "user", updatedBy: me },
        { id: "z-title-a", merchantKey: "ZEBRA", titleKey: "ALFA", categoryId: "food", origin: "user", updatedBy: me },
      ],
      merchants: names.map((name) => ({ merchantKey: name.toUpperCase(), displayName: name, merchantSource: "counterparty" as const })),
    });
    expect(rows.map((r) => r.key)).toEqual(["Cyna", "Ćma", "Dąb", "Lis", "Łoś", "Zebra", "z-title-a", "z-title-b"]);
  });
});

describe("§9 Więcej: '{n} zapamiętanych' inflected", () => {
  it("1 zapamiętany, 2 zapamiętane, 5 zapamiętanych, with the teen exceptions", () => {
    expect([0, 1, 2, 4, 5, 12, 14, 21, 22, 112, 124].map(sprzedawcySummary)).toEqual([
      "0 zapamiętanych", "1 zapamiętany", "2 zapamiętane", "4 zapamiętane", "5 zapamiętanych", "12 zapamiętanych",
      "14 zapamiętanych", "21 zapamiętanych", "22 zapamiętane", "112 zapamiętanych", "124 zapamiętane",
    ]);
  });
});
