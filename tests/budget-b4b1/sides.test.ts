/**
 * #129 B4b part 1 — §4.3's seed and new-category rule (AC10, and AC11's rule reused for categories a
 * previous plan lacks), written from the spec's own list, not from sides.ts.
 *
 * §4.3: "The first plan seeds: Przychody = every category of the Przychody colour group, Wpływy - ZUS,
 * Oszczędności - odsetki; poza planem = every is_own_transfer category, Oszczędności i inw. - inne, Spłata
 * karty kredytowej, Nieistotne - inne, Wypłata gotówki; every other category = Wydatki. A category created
 * later starts Przychody if in the Przychody colour group, poza planem if is_own_transfer, else Wydatki."
 * Brief: names match case- and edge-space-insensitively (lower(btrim(name))); listed names not found are
 * reported.
 */
import { describe, expect, it } from "vitest";
import { newCategorySide, seedSides } from "../../supabase/functions/_shared/budget/sides.ts";

const LISTED = [
  "Wpływy - ZUS", "Oszczędności - odsetki", "Oszczędności i inw. - inne", "Spłata karty kredytowej",
  "Nieistotne - inne", "Wypłata gotówki",
];
let n = 0;
const c = (name: string, colorGroup = "neutral", isOwnTransfer = false) => ({ id: `id-${++n}`, name, colorGroup, isOwnTransfer });

describe("AC11 rule — newCategorySide", () => {
  it("Przychody colour group → przychody; own transfer → poza planem; anything else → wydatki", () => {
    expect(newCategorySide({ colorGroup: "przychody", isOwnTransfer: false })).toBe("przychody");
    expect(newCategorySide({ colorGroup: "neutral", isOwnTransfer: true })).toBe("poza_planem");
    expect(newCategorySide({ colorGroup: "oszczednosci", isOwnTransfer: false })).toBe("wydatki");
    expect(newCategorySide({ colorGroup: "dom", isOwnTransfer: false })).toBe("wydatki");
  });
  it("names play no part in the new-category rule (a later category called „Wpływy - ZUS” is Wydatki)", () => {
    // newCategorySide takes no name at all: the seed's names apply to the first plan only (§11).
    expect(newCategorySide({ colorGroup: "neutral", isOwnTransfer: false })).toBe("wydatki");
  });
});

describe("AC10 — seedSides, the first plan's seed", () => {
  it("seeds every listed name, the colour group and own transfers; everything else is Wydatki; nothing missing", () => {
    const cats = [
      c("Wpływy - ZUS"), c("Oszczędności - odsetki", "oszczednosci"),
      c("Oszczędności i inw. - inne", "oszczednosci"), c("Spłata karty kredytowej", "platnosci"),
      c("Nieistotne - inne", "nieistotne"), c("Wypłata gotówki"),
      c("Invented salary", "przychody"), c("Invented own", "neutral", true), c("Invented food", "codzienne"),
      c("Invented interest-like", "oszczednosci"),
    ];
    const { sides, missingSeedNames } = seedSides(cats);
    expect(Object.fromEntries(cats.map((x) => [x.name, sides.get(x.id)]))).toEqual({
      "Wpływy - ZUS": "przychody",
      "Oszczędności - odsetki": "przychody",
      "Oszczędności i inw. - inne": "poza_planem",
      "Spłata karty kredytowej": "poza_planem",
      "Nieistotne - inne": "poza_planem",
      "Wypłata gotówki": "poza_planem",
      "Invented salary": "przychody",
      "Invented own": "poza_planem",
      "Invented food": "wydatki",
      "Invented interest-like": "wydatki",
    });
    expect(sides.size).toBe(cats.length);
    expect(missingSeedNames).toEqual([]);
  });

  it("matches listed names case-insensitively, Polish capitals included, and ignoring edge spaces", () => {
    const cats = [
      c("WPŁYWY - ZUS"), c("  oszczędności - ODSETKI  "), c("OSZCZĘDNOŚCI I INW. - INNE "),
      c(" spłata KARTY kredytowej"), c("NIEISTOTNE - INNE"), c("wypłata GOTÓWKI"),
    ];
    const { sides, missingSeedNames } = seedSides(cats);
    expect(cats.map((x) => sides.get(x.id))).toEqual([
      "przychody", "przychody", "poza_planem", "poza_planem", "poza_planem", "poza_planem",
    ]);
    expect(missingSeedNames).toEqual([]);
  });

  it("a name differing inside (double space, other dash) is NOT a match and the listed name is reported missing", () => {
    const cats = [c("Wpływy  - ZUS"), c("Wypłata–gotówki")];
    const { sides, missingSeedNames } = seedSides(cats);
    expect(cats.map((x) => sides.get(x.id))).toEqual(["wydatki", "wydatki"]);
    expect([...missingSeedNames].sort()).toEqual([...LISTED].sort());
  });

  it("reports exactly the listed names not found, in any case", () => {
    const { missingSeedNames } = seedSides([c("wpływy - zus"), c("Spłata karty kredytowej")]);
    expect([...missingSeedNames].sort()).toEqual(
      ["Oszczędności - odsetki", "Oszczędności i inw. - inne", "Nieistotne - inne", "Wypłata gotówki"].sort());
  });

  it("an empty category list seeds nothing and reports all six names", () => {
    const { sides, missingSeedNames } = seedSides([]);
    expect(sides.size).toBe(0);
    expect([...missingSeedNames].sort()).toEqual([...LISTED].sort());
  });
});
