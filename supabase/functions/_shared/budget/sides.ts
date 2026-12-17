/** Budget §4.3: the first plan's seed, and the rule for a category created later. */
import type { Side } from "./types.ts";

interface CategorySideInput {
  colorGroup: string;
  isOwnTransfer: boolean;
}

const INCOME_NAMES = ["Wpływy - ZUS", "Oszczędności - odsetki"];
const OUTSIDE_NAMES = [
  "Oszczędności i inw. - inne",
  "Spłata karty kredytowej",
  "Nieistotne - inne",
  "Wypłata gotówki",
];

// SQL lower(btrim(name)), categories_name_folded_key (20261003110000:65).
// btrim's default removes U+0020, rather than JavaScript trim's wider whitespace set.
export const folded = (name: string): string => name.replace(/^ +| +$/g, "").toLowerCase();

export function newCategorySide(c: CategorySideInput): Side {
  if (c.colorGroup === "przychody") return "przychody";
  return c.isOwnTransfer ? "poza_planem" : "wydatki";
}

export function seedSides(
  categories: readonly (CategorySideInput & { id: string; name: string })[],
): { sides: Map<string, Side>; missingSeedNames: string[] } {
  const income = new Set(INCOME_NAMES.map(folded));
  const outside = new Set(OUTSIDE_NAMES.map(folded));
  const found = new Set(categories.map((c) => folded(c.name)));
  const sides = new Map<string, Side>();
  for (const c of categories) {
    const name = folded(c.name);
    sides.set(
      c.id,
      c.colorGroup === "przychody" || income.has(name)
        ? "przychody"
        : c.isOwnTransfer || outside.has(name)
          ? "poza_planem"
          : "wydatki",
    );
  }
  return {
    sides,
    missingSeedNames: [...INCOME_NAMES, ...OUTSIDE_NAMES].filter((name) => !found.has(folded(name))),
  };
}
