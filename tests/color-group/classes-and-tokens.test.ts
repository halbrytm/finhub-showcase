/**
 * Job 1 AC44 (#102: moved from tests/e2e/categorise.spec.ts, which measured a badge and a list dot per
 * group in the browser): each of the 13 colour groups draws its badge with its own tint and ink and its
 * list dot with its own dot colour, every one of those tokens is defined, and Nieistotne uses exactly the
 * neutral palette. The slugs are spec §6.4's, written out here, not imported from the app.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { dotClass, tintClasses, toColorGroup, type ColorGroup } from "../../src/components/category-drawer/colours.ts";

const SLUGS = [
  "codzienne", "dom", "auto", "dzieci", "osobiste", "rozrywka", "platnosci",
  "nieistotne", "firmowe", "nieskat", "przychody", "oszczednosci", "neutral",
] as const;
const css = readFileSync(fileURLToPath(new URL("../../src/app/globals.css", import.meta.url)), "utf8");
const token = (name: string) => new RegExp(`--${name}:\\s*([^;]+);`).exec(css)?.[1]?.trim();

describe("AC44 — every group's badge and dot read that group's tokens", () => {
  for (const slug of SLUGS) {
    it(`${slug}: badge tint and ink, list dot, and all three tokens defined`, () => {
      expect(toColorGroup(slug)).toBe(slug);
      const tint = tintClasses(slug as ColorGroup).split(/\s+/);
      expect(tint).toContain(`bg-grp-${slug}-tint`);
      expect(tint).toContain(`text-grp-${slug}-ink`);
      expect(tint.filter((cls) => cls.startsWith("bg-") || cls.startsWith("text-"))).toHaveLength(2);
      expect(dotClass(slug as ColorGroup)).toBe(`bg-grp-${slug}-dot`);
      for (const part of ["tint", "dot", "ink"]) expect(token(`color-grp-${slug}-${part}`), `--color-grp-${slug}-${part}`).toBeTruthy();
    });
  }

  it("Nieistotne is the neutral palette, token for token; the other groups have colours of their own", () => {
    for (const part of ["tint", "dot", "ink"]) {
      expect(token(`color-grp-nieistotne-${part}`)).toBe(`var(--color-grp-neutral-${part})`);
    }
    const own = SLUGS.filter((slug) => slug !== "nieistotne").map((slug) => token(`color-grp-${slug}-tint`));
    expect(new Set(own).size).toBe(own.length);
  });

  it("a value no group has is drawn neutral, never unstyled", () => {
    for (const value of ["", "Dom", "unknown", null, undefined, 3]) expect(toColorGroup(value)).toBe("neutral");
  });
});
